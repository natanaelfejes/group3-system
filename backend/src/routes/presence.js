import express, { Router } from 'express';
import { pool } from '../db.js';
import { UUID } from '../repositories/helpers.js';
import { getAllUsers } from '../repositories/users.js';
import { getAllDesks } from '../repositories/desks.js';
import { DEFAULTS } from '../services/healthLogic.js';
import { deskLabel } from '../services/atDesk.js';

// Presence signal (docs/health-logic.md).
// POST /api/presence/heartbeat { userId, state?, idleMs? }  active, idle or locked (default active); idleMs = how long it was idle already
// DELETE /api/presence/heartbeat { userId }  the user switched sharing off: the entry is removed
// GET  /api/presence                        one row per user with a heartbeat in the last 30 min: { name, minutesAgo, desk, deskId }
// GET (a list of named people, without user ids) is only mounted when ENABLE_USER_ADMIN_API=1 and is for admins only.
// POST and DELETE need the person's own login. Both are checked in server.js.
const STATES = ['active', 'idle', 'locked'];

// Runs in server.js before the login check, which needs the userId. Too big -> 413, broken JSON -> 400.
const parseJson = express.json({ limit: '1kb' });
export const heartbeatBody = (req, res, next) =>
  parseJson(req, res, (err) => {
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Body too large' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Body is not valid JSON' });
    next(err);
  });

export function presenceRouter({ config, atDesk, now = Date.now }) {
  const router = Router();

  router.post('/heartbeat', (req, res) => {
    const userId = req.body?.userId;
    if (typeof userId !== 'string' || !UUID.test(userId)) return res.status(400).json({ error: 'userId must be a uuid' });
    const state = req.body.state ?? 'active'; // old clients send no state
    if (!STATES.includes(state)) return res.status(400).json({ error: 'state must be active, idle or locked' });
    const idleMs = Number.isFinite(req.body.idleMs) ? req.body.idleMs : 0;
    atDesk.beat(userId.toLowerCase(), state, idleMs);
    res.status(204).end();
  });

  // Sharing switched off in the browser: forget the person at once (same body as the heartbeat)
  router.delete('/heartbeat', (req, res) => {
    const userId = req.body?.userId;
    if (typeof userId !== 'string' || !UUID.test(userId)) return res.status(400).json({ error: 'userId must be a uuid' });
    atDesk.forget(userId.toLowerCase());
    res.status(204).end();
  });

  router.get('/', async (_req, res) => {
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    try {
      const names = new Map((await getAllUsers()).map((u) => [u.user_id, u.name]));
      const deskOf = new Map((await getAllDesks()).filter((d) => d.user_id).map((d) => [d.user_id, d.mac_address])); // desks.user_id
      const at = now();
      const staleMs = (config.presenceStaleMin ?? DEFAULTS.presenceStaleMin) * 60_000;
      const shown = atDesk.all().filter(([userId, rec]) => names.has(userId) && at - rec.lastBeatAt <= staleMs);
      const rows = shown.map(([userId, rec]) => {
        const minutesAgo = Math.floor((at - rec.lastActiveAt) / 60_000); // since the last input in the app
        const desk = deskLabel(rec, at, config.breakMin ?? DEFAULTS.breakMin);
        return { name: names.get(userId), minutesAgo, desk, deskId: deskOf.get(userId) ?? null };
      });
      rows.sort((a, b) => a.name.localeCompare(b.name)); // by name, not by activity
      res.json(rows);
    } catch (err) {
      console.error(`Presence error: ${err.message || err.code}`);
      res.status(503).json({ error: 'Presence data not available' });
    }
  });

  return router;
}
