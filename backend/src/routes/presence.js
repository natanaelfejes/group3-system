import express, { Router } from 'express';
import { pool } from '../db.js';
import { UUID } from '../repositories/helpers.js';
import { getAllUsers } from '../repositories/users.js';
import { getAllDesks } from '../repositories/desks.js';
import { DEFAULTS, presenceStatus } from '../services/healthLogic.js';
import { countedMs, makeDesk } from '../services/atDesk.js';
import { getIntervalsMany } from '../repositories/presenceIntervals.js';

// ===== Presence signal (docs/health-logic.md) =====
// POST /api/presence/heartbeat { userId, state?, idleMs? }  active, idle or locked (default active); idleMs = how long it was idle already
// DELETE /api/presence/heartbeat { userId }  the user switched sharing off: the entry is removed
// GET  /api/presence                        one row per user who sent a heartbeat: { name, state, confidence, minutesAgo, desk, deskId, atDeskMinutes }
// GET (a list of named people, without user ids) is only mounted when ENABLE_USER_ADMIN_API=1 and is for admins only.
// POST and DELETE need the person's own login: nobody can report or erase somebody else's presence.
// Both rules are in "Who may call what" in server.js.
// Mounted before the app-wide express.json(), so the small body limit below applies.
const STATES = ['active', 'idle', 'locked'];

export function presenceRouter({ presence, monitor, config, atDesk = null, now = Date.now, adminApi = false }) {
  const router = Router();

  router.post('/heartbeat', express.json({ limit: '1kb' }), (req, res) => {
    const userId = req.body?.userId;
    if (typeof userId !== 'string' || !UUID.test(userId)) return res.status(400).json({ error: 'userId must be a uuid' });
    const state = req.body.state ?? 'active'; // old clients send no state
    if (!STATES.includes(state)) return res.status(400).json({ error: 'state must be active, idle or locked' });
    const idleMs = Number.isFinite(req.body.idleMs) ? req.body.idleMs : 0;
    presence.beat(userId.toLowerCase(), state);
    atDesk?.beat(userId.toLowerCase(), state, idleMs);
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
      const deskOf = new Map((await getAllDesks()).filter((d) => d.user_id).map((d) => [d.user_id, d.mac_address])); // desks.user_id
      const at = now();
      const startOfDay = new Date(at).setHours(0, 0, 0, 0);
      const shown = presence.all().filter(([userId]) => names.has(userId)); // heartbeats for ids we do not know are not shown
      const stored = (await getIntervalsMany(shown.map(([userId]) => userId), startOfDay, at)) ?? new Map(); // one query for everyone
      const rows = shown.map(([userId, appAt]) => {
        const { status, minutesAgo } = presenceStatus({ appAt, movedAt: monitor.snapshot(userId)?.lastMovedAt ?? null }, at, config);
        // no fresh app heartbeat (30 min by default): listed as away, not hidden
        const desk = status === 'unknown' ? 'away' : atDesk?.label(userId, config.breakMin ?? DEFAULTS.breakMin) ?? 'away';
        const list = [...(stored.get(userId) ?? []), ...(atDesk?.memory(userId) ?? [])];
        const today = makeDesk(list.map((i) => ({ a: Math.max(i.a, startOfDay), b: Math.min(i.b, at) })).filter((i) => i.b > i.a));
        return { name: names.get(userId), ...presence.view(userId), minutesAgo, desk, deskId: deskOf.get(userId) ?? null, atDeskMinutes: today ? Math.floor(countedMs(today.from, at, today) / 60_000) : 0 };
      });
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
