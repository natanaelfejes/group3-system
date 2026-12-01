import express, { Router } from 'express';
import { pool } from '../db.js';
import { getAllUsers } from '../repositories/users.js';
import { presenceStatus } from '../services/healthLogic.js';

// ===== Presence signal (docs/health-logic.md) =====
// POST /api/presence/heartbeat { userId, state? }  the browser says what the app saw: active, idle or locked (default active)
// DELETE /api/presence/heartbeat { userId }  the user switched sharing off: the entry is removed
// GET  /api/presence                        one row per user who sent a heartbeat: { name, state, confidence, minutesAgo }
// No auth yet, so GET (a list of named people) is only mounted when ENABLE_USER_ADMIN_API=1, like the users admin
// routes, and has no user ids. It must go behind the admin role, and POST behind the login, once auth is merged.
// Mounted before the app-wide express.json(), so the small body limit below applies.
const STATES = ['active', 'idle', 'locked'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function presenceRouter({ presence, monitor, config, now = Date.now, adminApi = false }) {
  const router = Router();

  router.post('/heartbeat', express.json({ limit: '1kb' }), (req, res) => {
    const userId = req.body?.userId;
    if (typeof userId !== 'string' || !UUID.test(userId)) return res.status(400).json({ error: 'userId must be a uuid' });
    const state = req.body.state ?? 'active'; // old clients send no state
    if (!STATES.includes(state)) return res.status(400).json({ error: 'state must be active, idle or locked' });
    presence.beat(userId.toLowerCase(), state);
    res.status(204).end();
  });

  // Sharing switched off in the browser: forget the person at once (same body and limit as the heartbeat)
  router.delete('/heartbeat', express.json({ limit: '1kb' }), (req, res) => {
    const userId = req.body?.userId;
    if (typeof userId !== 'string' || !UUID.test(userId)) return res.status(400).json({ error: 'userId must be a uuid' });
    presence.remove(userId.toLowerCase());
    res.status(204).end();
  });

  if (adminApi) router.get('/', async (_req, res) => {
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    try {
      const names = new Map((await getAllUsers()).map((u) => [u.user_id, u.name]));
      const at = now();
      const rows = presence
        .all()
        .filter(([userId]) => names.has(userId)) // heartbeats for ids we do not know are not shown
        .map(([userId, appAt]) => ({
          name: names.get(userId),
          ...presence.view(userId),
          status: presenceStatus({ appAt, movedAt: monitor.snapshot(userId)?.lastMovedAt ?? null }, at, config),
        }))
        .filter((row) => row.status.status !== 'unknown') // no fresh app heartbeat (30 min by default): not listed
        .map(({ status, ...row }) => ({ ...row, minutesAgo: status.minutesAgo }))
        .sort((a, b) => a.name.localeCompare(b.name)); // by name, not by activity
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
