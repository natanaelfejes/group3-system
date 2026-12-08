// ===== error_fixes table and desks.powered_off (backend/sql/004-maintenance.sql) =====
// deskId here is the desk's MAC address as the simulator knows it (lowercase).
import { pool } from '../db.js';
import { rows } from './helpers.js';

const mac = (deskId) => deskId.toLowerCase();

// Set of "code:time_s" for the errors of this desk that are marked fixed.
export async function getFixedKeys(deskId, db = pool) {
  const found = await rows(db, 'select error_code, error_time_s from error_fixes where desk_id = $1', [mac(deskId)]);
  return new Set(found.map((r) => `${r.error_code}:${Number(r.error_time_s)}`));
}

// errors = [{ time_s, errorCode }]. Already fixed ones are skipped.
export const markFixed = (deskId, errors, db = pool) =>
  rows(
    db,
    `insert into error_fixes (desk_id, error_code, error_time_s)
     select $1, e.code, e.t from unnest($2::int[], $3::numeric[]) as e(code, t) on conflict do nothing`,
    [mac(deskId), errors.map((e) => e.errorCode), errors.map((e) => e.time_s)],
  );

export async function isPoweredOff(deskId, db = pool) {
  const found = await rows(db, 'select powered_off from desks where mac_address = $1', [mac(deskId)]);
  return found[0]?.powered_off === true;
}

// A desk the simulator knows but HeightHub has no row for gets one, so the flag has somewhere to live.
export const setPoweredOff = (deskId, poweredOff, manufacturer, db = pool) =>
  rows(
    db,
    `insert into desks (mac_address, manufacturer, powered_off) values ($1, $3, $2)
     on conflict (mac_address) do update set powered_off = excluded.powered_off`,
    [mac(deskId), poweredOff, manufacturer],
  );

// True for "table or column does not exist": sql/004-maintenance.sql has not been run yet.
export const noMaintenanceTable = (err) => err?.code === '42P01' || err?.code === '42703';

export async function readOr(fallback, fn) {
  try {
    return await fn();
  } catch (err) {
    console.error(`Maintenance data not available: ${err.message || err.code}`);
    return fallback;
  }
}
