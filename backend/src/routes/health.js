import { Router } from 'express';
import { pool } from '../db.js';
import { getLastHealth, getHealthWithPrevious } from '../repositories/health.js';
import { getActiveRoutine } from '../repositories/routines.js';
import { dueReminder, minutesBetween, standGoalPercent } from '../services/healthLogic.js';

// ===== GET /api/health/:userId =====
// Current reminder, today's sitting and standing minutes, and when the desk last moved.
// Reads the database and the monitor's memory only, never the simulator, so it works while the simulator is down.
// See docs/health-logic.md.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function healthRouter(monitor, config) {
  const router = Router();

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
      const today = minutesBetween(await getHealthWithPrevious(userId, new Date(startOfDay)), startOfDay, now);
      today.standGoalPct = standGoalPercent(today.standingMinutes, config);
      const lastMovedAt = live?.lastMovedAt ?? null;
      res.json({
        userId,
        position: period?.position ?? null,
        since: period ? new Date(period.since).toISOString() : null,
        minutesInPosition: period ? Math.floor((now - period.since) / 60_000) : null,
        reminder: dueReminder(period, routine, now, config),
        today,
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
