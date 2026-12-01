// ===== desk_usage_daily table (backend/sql/002-desk-usage-daily.sql) =====
import { pool } from '../db.js';
import { rows } from './helpers.js';

// One row per desk and day; running it again the same day overwrites with the newer totals.
export const upsertUsage = (deskId, day, { sitStand, activations, errors }, db = pool) =>
  rows(
    db,
    `insert into desk_usage_daily (desk_id, day, sit_stand_total, activations_total, error_count) values ($1, $2, $3, $4, $5)
     on conflict (desk_id, day) do update set sit_stand_total = excluded.sit_stand_total,
       activations_total = excluded.activations_total, error_count = excluded.error_count`,
    [deskId, day, sitStand, activations, errors],
  );

// Rows from `day` on ('YYYY-MM-DD'), with the day as text.
export const getUsageSince = (day, db = pool) =>
  rows(db, 'select desk_id, day::text as day, sit_stand_total, activations_total, error_count from desk_usage_daily where day >= $1 order by day', [day]);

// True for "table or column does not exist": the SQL file has not been run yet.
export const noUsageTable = (err) => err?.code === '42P01' || err?.code === '42703';
