import { Router } from 'express';
import { pool } from '../db.js';
import { UUID } from '../repositories/helpers.js';
import { getHealthWithPrevious, getHeightsSince, getRecentHeights } from '../repositories/health.js';
import { bestArm, MIN_RESOLVED } from '../services/adaptive.js';
import { getArmStats } from '../repositories/reminderEvents.js';
import { loadDesk } from '../services/deskData.js';
import { buildStats, dayStarts, favouriteHeights, HISTORY_DAYS, previousHeight } from '../services/insights.js';

// ===== GET /api/stats/:userId?days=7|28 and GET /api/heights/:userId =====
// Read the health table and the monitor's memory only. Stats are 28 days of personal history, so they are only served
// when ENABLE_USER_ADMIN_API=1 (404 otherwise) until the routes check the logged-in user (SCRUM-75). Heights stay open for the dashboard.
// See docs/health-logic.md.
const DAY = 86_400_000;

export function insightsRouter(monitor, { adminApi = false, atDesk = null } = {}) {
  const router = Router();

  if (adminApi) router.get('/stats/:userId', async (req, res) => {
    const userId = String(req.params.userId).toLowerCase();
    if (!UUID.test(userId)) return res.status(400).json({ error: 'userId must be a uuid' });
    const days = req.query.days === undefined ? 7 : Number(req.query.days);
    if (days !== 7 && days !== HISTORY_DAYS) return res.status(400).json({ error: 'days must be 7 or 28' });
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    try {
      const now = Date.now();
      const from = dayStarts(now, HISTORY_DAYS)[0];
      const rows = await getHealthWithPrevious(userId, new Date(from));
      const desk = await loadDesk(atDesk, userId, from, now);
      // adaptive: the sit limit that has worked best so far, once reminders adapt (docs/health-logic.md), else null
      const arm = await getArmStats(userId, { loadDesk: (from) => loadDesk(atDesk, userId, from, now) });
      const best = arm && arm.resolved >= MIN_RESOLVED ? bestArm(arm.arms) : null;
      res.json({ ...buildStats(rows, now, days, desk), adaptive: best && { bestMin: best } });
    } catch (err) {
      console.error(`Stats error: ${err.message || err.code}`);
      res.status(503).json({ error: 'Stats not available' });
    }
  });

  router.get('/heights/:userId', async (req, res) => {
    const userId = String(req.params.userId).toLowerCase();
    if (!UUID.test(userId)) return res.status(400).json({ error: 'userId must be a uuid' });
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    try {
      const recent = await getRecentHeights(userId);
      // the monitor's last reading is the desk's current height; without it, the newest recorded one
      const current = monitor.snapshot(userId)?.lastHeight ?? recent[0]?.height_mm ?? null;
      const { sit, stand } = favouriteHeights(
        await getHeightsSince(userId, new Date(Date.now() - 30 * DAY)),
        await loadDesk(atDesk, userId, Date.now() - 30 * DAY, Date.now()),
      );
      res.json({ sit, stand, previousMm: previousHeight(recent, current) });
    } catch (err) {
      console.error(`Heights error: ${err.message || err.code}`);
      res.status(503).json({ error: 'Heights not available' });
    }
  });

  return router;
}
