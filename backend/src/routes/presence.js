import express, { Router } from 'express';
import { pool } from '../db.js';
import { getAllUsers } from '../repositories/users.js';
import { DEFAULTS, presenceStatus } from '../services/healthLogic.js';
import { countedMs, makeDesk } from '../services/atDesk.js';
import { loadIntervals } from '../services/deskData.js';

// ===== Presence signal (docs/health-logic.md) =====
// POST /api/presence/heartbeat { userId, state? }  the browser says what the app saw: active, idle or locked (default active)
// DELETE /api/presence/heartbeat { userId }  the user switched sharing off: the entry is removed
// GET  /api/presence                        one row per user who sent a heartbeat: { name, state, confidence, minutesAgo }
// No auth yet, so GET (a list of named people) is only mounted when ENABLE_USER_ADMIN_API=1, like the users admin
// routes, and has no user ids. It must go behind the admin role, and POST behind the login, once auth is merged.
// Mounted before the app-wide express.json(), so the small body limit below applies.
const STATES = ['active', 'idle', 'locked'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function presenceRouter({ presence, monitor, config, atDesk = null, now = Date.now, adminApi = false }) {
  const router = Router();

  router.post('/heartbeat', express.json({ limit: '1kb' }), (req, res) => {
    const userId = req.body?.userId;
    if (typeof userId !== 'string' || !UUID.test(userId)) return res.status(400).json({ error: 'userId must be a uuid' });
    const state = req.body.state ?? 'active'; // old clients send no state
    if (!STATES.includes(state)) return res.status(400).json({ error: 'state must be active, idle or locked' });
    presence.beat(userId.toLowerCase(), state);
    atDesk?.beat(userId.toLowerCase(), state);
    res.status(204).end();
  });

  // Sharing switched off in the browser: forget the person at once (same body and limit as the heartbeat)
  router.delete('/heartbeat', express.json({ limit: '1kb' }), (req, res) => {
    const userId = req.body?.userId;
    if (typeof userId !== 'string' || !UUID.test(userId)) return res.status(400).json({ error: 'userId must be a uuid' });
    presence.remove(userId.toLowerCase());
    atDesk?.remove(userId.toLowerCase());
    res.status(204).end();
  });

  if (adminApi) router.get('/', async (_req, res) => {
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    try {
      const names = new Map((await getAllUsers()).map((u) => [u.user_id, u.name]));
      const at = now();
      const rows = [];
      for (const [userId, appAt] of presence.all()) {
        if (!names.has(userId)) continue; // heartbeats for ids we do not know are not shown
        const { status, minutesAgo } = presenceStatus({ appAt, movedAt: monitor.snapshot(userId)?.lastMovedAt ?? null }, at, config);
        if (status === 'unknown') continue; // no fresh app heartbeat (30 min by default): not listed
        // desk: 'at_desk' | 'away' | 'break' from the same signal that drives the reminders; atDeskMinutes is today's total
        const startOfDay = new Date(at).setHours(0, 0, 0, 0);
        const list = (await loadIntervals(atDesk, userId, startOfDay, at)) ?? [];
        const desk = atDesk?.label(userId, config.breakMin ?? DEFAULTS.breakMin) ?? 'away';
        const today = makeDesk(list.map((i) => ({ a: Math.max(i.a, startOfDay), b: Math.min(i.b, at) })).filter((i) => i.b > i.a));
        rows.push({ name: names.get(userId), ...presence.view(userId), minutesAgo, desk, atDeskMinutes: today ? Math.floor(countedMs(today.from, at, today) / 60_000) : 0 });
      }
      rows.sort((a, b) => a.name.localeCompare(b.name)); // by name, not by activity
      res.json(rows);
    } catch (err) {
      console.error(`Presence error: ${err.message || err.code}`);
      res.status(503).json({ error: 'Presence data not available' });
    }
  });

  // Body problems on this route: too big -> 413, broken JSON -> 400 (the app-wide handler would say 500 for too big)
  router.use((err, _req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Body too large' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Body is not valid JSON' });
    next(err);
  });

  return router;
}
