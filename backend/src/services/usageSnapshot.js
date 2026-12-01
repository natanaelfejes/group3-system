// ===== Daily usage snapshot =====
// Reads each assigned-or-not desk's counters from the simulator and stores them for today (server local day), so the
// anomaly check can compare days. deps: listDesks() -> [{ desk_id, mac_address }], getDesk(mac), save(deskId, day, counts).
// Safe to run any number of times a day. Never throws.
import { localDay } from './anomalies.js';
import { noUsageTable } from '../repositories/usage.js';

let warned = false;
export async function snapshotUsage({ listDesks, getDesk, save }, now = Date.now()) {
  const day = localDay(now);
  try {
    for (const { desk_id: deskId, mac_address: mac } of await listDesks()) {
      if (!mac) continue;
      try {
        const desk = await getDesk(mac);
        await save(deskId, day, {
          sitStand: desk.usage?.sitStandCounter ?? null,
          activations: desk.usage?.activationsCounter ?? null,
          errors: desk.lastErrors?.length ?? 0,
        });
      } catch (err) {
        if (noUsageTable(err)) throw err;
        // desk off or unreachable: skip it, the next run tries again
      }
    }
  } catch (err) {
    if (noUsageTable(err)) {
      if (!warned) console.warn('desk_usage_daily is missing: run backend/sql/002-desk-usage-daily.sql. Usage snapshots are off.');
      warned = true;
    } else console.error(`Usage snapshot: ${err.message || err.code}`);
  }
}
