import { Router } from 'express';
import { pool } from '../db.js';
import { getAllDesks } from '../repositories/desks.js';

// GET /api/maintenance/anomalies: desks that did not reach their last target (services/stuckWatch.js).
// Only served when ENABLE_USER_ADMIN_API=1 (404 otherwise), until maintenance has a login.
export function maintenanceRouter({ adminApi = false, stuck, db = pool, deskName = async () => null } = {}) {
  const router = Router();
  if (!adminApi) return router;

  router.get('/maintenance/anomalies', async (_req, res) => {
    if (!db) return res.status(503).json({ error: 'Database not configured' });
    try {
      const deskIdOf = new Map((await getAllDesks(db)).map((d) => [d.mac_address, d.desk_id]));
      const flags = (stuck?.list() ?? []).map((s) => ({
        deskId: deskIdOf.get(s.mac) ?? s.mac,
        mac: s.mac,
        metric: 'stuck',
        reason: `Did not reach ${s.targetMm} mm, stopped at ${s.positionMm} mm`,
      }));
      // Simulator names, best effort and in parallel: a failed lookup gives null, never a failed response
      const names = await Promise.all(flags.map((f) => Promise.resolve().then(() => deskName(f.mac)).catch(() => null)));
      res.json(flags.map((f, i) => ({ ...f, name: names[i] })));
    } catch (err) {
      console.error(`Maintenance list error: ${err.message || err.code}`);
      res.status(503).json({ error: 'Maintenance data not available' });
    }
  });

  return router;
}
