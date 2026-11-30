import { Router } from 'express';
import { pool } from '../db.js';
import { getLastHealth, getHealthWithPrevious } from '../repositories/health.js';
import { getActiveRoutine } from '../repositories/routines.js';
import { getAllDesks, getDeskByUser } from '../repositories/desks.js';
import { getPresetById } from '../repositories/presets.js';
import { dueReminder, minutesBetween, standTargetMm } from '../services/healthLogic.js';

// ===== GET /api/health/:userId =====
// Current reminder, today's sitting and standing minutes, and when the desk last moved.
// Reads the database and the monitor's memory only, never the simulator, so it works while the simulator is down.
// See docs/health-logic.md.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function healthRouter(monitor, config) {
  const router = Router();

  // One row per desk: when it last moved. Nothing else (no height, no person, no reminders).
  // No auth yet, like /api/desks: it must go behind the admin role once auth is merged.
  router.get('/activity', async (_req, res) => {
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    try {
      const now = Date.now();
      const moved = monitor.lastMovedByMac();
      const desks = (await getAllDesks()).filter((d) => d.mac_address);
      res.json(
        desks.map((d) => {
          const at = moved.get(d.mac_address) ?? null;
          return { deskId: d.mac_address, manufacturer: d.manufacturer, lastMovedMinutesAgo: at === null ? null : Math.floor((now - at) / 60_000) };
        }),
      );
    } catch (err) {
      console.error(`Health activity error: ${err.message || err.code}`);
      res.status(503).json({ error: 'Health data not available' });
    }
  });

  router.get('/:userId', async (req, res) => {
    const { userId } = req.params;
    if (!UUID.test(userId)) return res.status(400).json({ error: 'userId must be a uuid' });
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    try {
      const now = Date.now();
      const startOfDay = new Date(now).setHours(0, 0, 0, 0);
      const live = monitor.snapshot(userId);
      let period = live?.position ? live : null;
      if (!period) {
        const last = await getLastHealth(userId);
        if (last) period = { position: last.position, since: new Date(last.recorded_at).getTime() };
      }
      const routine = await getActiveRoutine(userId);
      const today = minutesBetween(await getHealthWithPrevious(userId, new Date(startOfDay)), startOfDay, now, live?.firstSeenAt);
      const desk = await getDeskByUser(userId);
      const standing = routine?.standing_preset_id ? await getPresetById(routine.standing_preset_id) : null;
      const lastMovedAt = live?.lastMovedAt ?? null;
      res.json({
        userId,
        position: period?.position ?? null,
        since: period ? new Date(period.since).toISOString() : null,
        minutesInPosition: period ? Math.max(0, Math.floor((now - period.since) / 60_000)) : null, // not negative if the row's clock is ahead
        reminder: dueReminder(period, routine, now, config),
        today,
        // for the "stand now" button: PUT /api/desks/:deskId/position with { position_mm: standHeightMm }
        deskId: desk?.mac_address ?? null,
        standHeightMm: standTargetMm(standing),
        lastMovedAt: lastMovedAt && new Date(lastMovedAt).toISOString(),
        lastMovedMinutesAgo: lastMovedAt && Math.floor((now - lastMovedAt) / 60_000),
      });
    } catch (err) {
      console.error(`Health status error: ${err.message || err.code}`);
      res.status(503).json({ error: 'Health data not available' });
    }
  });

  return router;
}
