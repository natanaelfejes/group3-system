import { Router } from 'express';

// 404 unless ENABLE_USER_ADMIN_API=1. Maintenance workers and admins only (checked in server.js).
export function maintenanceRouter({ adminApi = false, stuck, deskName }) {
  const router = Router();
  if (!adminApi) return router;

  // Desks that did not reach their last target height: [{ mac, name, reason }]
  router.get('/maintenance/stuck-desks', async (_req, res) => {
    res.json(await Promise.all(stuck.list().map(async ({ mac, targetMm, positionMm }) => ({
      mac,
      name: (await deskName(mac).catch(() => null)) ?? null, // a failed lookup never hides the desk
      reason: `Did not reach ${targetMm} mm, stopped at ${positionMm} mm`,
    }))));
  });

  return router;
}
