import { Router } from 'express';
import { pool } from '../db.js';
import { transaction } from '../repositories/helpers.js';
import { forgetUser } from './health.js';

// ===== GET /api/users/:userId/export and DELETE /api/users/:userId/data =====
// A person's right to a copy of their data and to have their history erased (GDPR art. 15, 17, 20).
// Only mounted when ENABLE_USER_ADMIN_API=1 (see server.js): no authentication yet, so anyone who can reach it can
// read or erase any user's history. Must get a login check (own id or admin) once PR #13 is merged.
// See docs/health-logic.md.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The table is only there after backend/sql/003-reminder-events.sql has been run
const hasEvents = async (db) => (await db.query(`select to_regclass('reminder_events') is not null as ok`)).rows[0].ok;

const hasIntervals = async (db) => (await db.query(`select to_regclass('presence_intervals') is not null as ok`)).rows[0].ok;

export function userDataRouter({ monitor, presence, atDesk } = {}) {
  const router = Router();

  // The Settings page probes with HEAD to see whether the routes exist. Without this Express would run the whole GET.
  router.head('/users/:userId/export', (req, res) => res.sendStatus(UUID.test(req.params.userId) ? 204 : 400));

  router.get('/users/:userId/export', async (req, res) => {
    const { userId } = req.params;
    if (!UUID.test(userId)) return res.status(400).json({ error: 'userId must be a uuid' });
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    try {
      const q = async (text) => (await pool.query(text, [userId])).rows;
      const [user] = await q('select user_id, name, email, role, created_at from users where user_id = $1');
      if (!user) return res.status(404).json({ error: 'User not found' });
      const events = (await hasEvents(pool))
        ? await q('select fired_at, arm_min, stood_within_10 from reminder_events where user_id = $1 order by fired_at')
        : [];
      const intervals = (await hasIntervals(pool))
        ? await q('select started_at, ended_at from presence_intervals where user_id = $1 order by started_at')
        : [];
      const out = {
        exportedAt: new Date().toISOString(),
        account: { userId: user.user_id, name: user.name, email: user.email, role: user.role, createdAt: user.created_at },
        presets: (await q('select preset_id, position_name, value from presets where user_id = $1 order by position_name')).map((r) => ({
          presetId: r.preset_id, name: r.position_name, heightCm: r.value,
        })),
        routines: (await q('select * from routines where user_id = $1 order by created_at')).map((r) => ({
          routineId: r.routine_id, name: r.routine_name, sitMinutes: r.sit_minutes, standMinutes: r.stand_minutes,
          sittingPresetId: r.sitting_preset_id, standingPresetId: r.standing_preset_id, active: r.is_active, createdAt: r.created_at,
        })),
        positionHistory: (await q('select position, recorded_at, height_mm from health where user_id = $1 order by recorded_at')).map((r) => ({
          position: r.position, recordedAt: r.recorded_at, heightMm: r.height_mm,
        })),
        presenceIntervals: intervals.map((r) => ({ startedAt: r.started_at, endedAt: r.ended_at })), // when you were at the desk
        reminderEvents: events.map((r) => ({ firedAt: r.fired_at, limitMinutes: r.arm_min, stoodWithin10Minutes: r.stood_within_10 })),
      };
      res.set('Content-Disposition', `attachment; filename="heighthub-data-${userId}.json"`);
      res.json(out); // Dates serialise as ISO 8601
    } catch (err) {
      console.error(`Export error: ${err.message || err.code}`);
      res.status(503).json({ error: 'Export not available' });
    }
  });

  // Keeps the account and the desk assignment. Counts are rows deleted.
  router.delete('/users/:userId/data', async (req, res) => {
    const userId = req.params.userId.toLowerCase(); // the in-memory caches are keyed by the lowercase uuid
    if (!UUID.test(userId)) return res.status(400).json({ error: 'userId must be a uuid' });
    if (req.body?.confirm !== 'DELETE') return res.status(400).json({ error: 'Send {"confirm":"DELETE"} to confirm' });
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    try {
      atDesk?.forget(userId);
      monitor?.forget(userId); // before the delete, so an in-flight monitor write can't land after it
      const deleted = await transaction(pool, async (db) => {
        if (!(await db.query('select 1 from users where user_id = $1', [userId])).rowCount) return null;
        const del = async (table) => (await db.query(`delete from ${table} where user_id = $1`, [userId])).rowCount; // fixed names
        const reminderEvents = (await hasEvents(db)) ? await del('reminder_events') : 0;
        const presenceIntervals = (await hasIntervals(db)) ? await del('presence_intervals') : 0;
        return { health: await del('health'), reminderEvents, presenceIntervals };
      });
      if (!deleted) return res.status(404).json({ error: 'User not found' });
      forgetUser(userId);
      monitor?.forget(userId);
      presence?.remove(userId);
      atDesk?.forget(userId);
      res.json({ deleted });
    } catch (err) {
      console.error(`Delete data error: ${err.message || err.code}`);
      res.status(503).json({ error: 'Delete not available' });
    }
  });

  return router;
}
