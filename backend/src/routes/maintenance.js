import { Router } from 'express';

// GET /api/maintenance/stuck: desks that did not reach their last target (services/stuckWatch.js).
// Only served when ENABLE_USER_ADMIN_API=1 (404 otherwise), until maintenance has a login.
export function maintenanceRouter({ adminApi = false, stuck, deskName = async () => null } = {}) {
  const router = Router();
  if (!adminApi) return router;

  router.get('/maintenance/stuck', async (_req, res) => {
    const list = stuck.list();
    // Simulator names, best effort and in parallel: a failed lookup gives null, never a failed response
    const names = await Promise.all(list.map((s) => deskName(s.mac).catch(() => null)));
    res.json(list.map((s, i) => ({ mac: s.mac, name: names[i], reason: `Did not reach ${s.targetMm} mm, stopped at ${s.positionMm} mm` })));
  });

  return router;
}
