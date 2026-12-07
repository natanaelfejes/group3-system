import { Router } from 'express';
import { pool } from '../db.js';
import { getAllDesks } from '../repositories/desks.js';
import { getUsageSince, noUsageTable } from '../repositories/usage.js';
import { deskAnomalies, localDay } from '../services/anomalies.js';

// ===== GET /api/maintenance/anomalies =====
// Desks whose usage or error count yesterday was unusual (services/anomalies.js) plus desks that did not reach their
// last target (services/stuckWatch.js). Only served when ENABLE_USER_ADMIN_API=1 (404 otherwise), like /api/stats,
// until maintenance has a login. See docs/health-logic.md.
const DAY = 86_400_000;
let warned = false;

export function maintenanceRouter({ adminApi = false, stuck, db = pool, deskName = async () => null, now: clock = Date.now } = {}) {
  const router = Router();
  if (!adminApi) return router;

  router.get('/maintenance/anomalies', async (_req, res) => {
    if (!db) return res.status(503).json({ error: 'Database not configured' });
    try {
      const now = clock();
      const desks = await getAllDesks(db);
      const macOf = new Map(desks.map((d) => [d.desk_id, d.mac_address ?? d.desk_id]));
      let flags = [];
      try {
        flags = deskAnomalies(await getUsageSince(localDay(now - 16 * DAY), db), localDay(now))
          .map((f) => ({ ...f, mac: macOf.get(f.deskId) ?? f.deskId }));
      } catch (err) {
        if (!noUsageTable(err)) throw err;
        if (!warned) console.warn('desk_usage_daily is missing: run backend/sql/002-desk-usage-daily.sql. Only stuck desks are flagged.');
        warned = true;
      }
      const byMac = new Map(desks.map((d) => [d.mac_address, d.desk_id]));
      const today = localDay(now);
      for (const s of stuck?.list() ?? [])
        flags.push({
          deskId: byMac.get(s.mac) ?? s.mac, mac: s.mac, metric: 'stuck', value: s.positionMm, median: s.targetMm, z: null,
          day: today, reason: `Did not reach ${s.targetMm} mm, stopped at ${s.positionMm} mm`,
        });
      // Simulator names, best effort and in parallel: a failed lookup gives null, never a failed response
      const names = new Map(await Promise.all([...new Set(flags.map((f) => f.mac))].map(
        async (mac) => [mac, await Promise.resolve().then(() => deskName(mac)).catch(() => null)])));
      res.json(flags.map((f) => ({ ...f, name: names.get(f.mac) })));
    } catch (err) {
      console.error(`Anomalies error: ${err.message || err.code}`);
      res.status(503).json({ error: 'Anomalies not available' });
    }
  });

  return router;
}
