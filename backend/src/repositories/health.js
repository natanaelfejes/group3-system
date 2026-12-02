// ===== health table =====
// A log of when a user sat down or stood up. position is 'sitting' or 'standing' (check constraint).
import { pool } from '../db.js';
import { rows, first } from './helpers.js';

export const getAllHealth = (db = pool) => rows(db, 'select * from health order by recorded_at desc');

// The user's rows, newest first. from / to (Date or ISO string) are optional and inclusive.
export const getHealthByUser = (userId, { from = null, to = null } = {}, db = pool) =>
  rows(
    db,
    `select * from health where user_id = $1
       and ($2::timestamptz is null or recorded_at >= $2)
       and ($3::timestamptz is null or recorded_at <= $3)
     order by recorded_at desc`,
    [userId, from, to],
  );

// Logs that the user is now sitting or standing. Returns the new row.
export const recordPosition = (userId, position, db = pool) =>
  first(db, 'insert into health (user_id, position) values ($1, $2) returning *', [userId, position]);

// Same, but with the time the change really happened (Date or ISO string) and the settled desk height in mm
// (null if unknown or outside 600-1400, which the column would refuse).
// If the column does not exist yet (code deployed before backend/sql/001 was run), it inserts without the height
// so recording never stops, and warns once.
let warnedNoHeight = false;
export async function recordPositionAt(userId, position, at, heightMm = null, db = pool) {
  const height = heightMm >= 600 && heightMm <= 1400 ? Math.round(heightMm) : null;
  try {
    return await first(db, 'insert into health (user_id, position, recorded_at, height_mm) values ($1, $2, $3, $4) returning *', [userId, position, at, height]);
  } catch (err) {
    if (err.code !== '42703') throw err;
    if (!warnedNoHeight) console.warn('health.height_mm is missing: run backend/sql/001-health-height.sql. Recording without heights.');
    warnedNoHeight = true;
    return first(db, 'insert into health (user_id, position, recorded_at) values ($1, $2, $3) returning *', [userId, position, at]);
  }
}

// The user's newest row, or null.
export const getLastHealth = (userId, db = pool) =>
  first(db, 'select * from health where user_id = $1 order by recorded_at desc limit 1', [userId]);

// Rows from `from` on plus the one row just before it, so the position at `from` is known. Oldest first.
export const getHealthWithPrevious = (userId, from, db = pool) =>
  rows(
    db,
    `select * from health where user_id = $1
       and recorded_at >= coalesce((select max(recorded_at) from health where user_id = $1 and recorded_at < $2), $2)
     order by recorded_at`,
    [userId, from],
  );

// The user's rows with a height since `from`, for the favourite heights. Newest first.
export const getHeightsSince = (userId, from, db = pool) =>
  rows(db, 'select position, height_mm, recorded_at from health where user_id = $1 and height_mm is not null and recorded_at >= $2 order by recorded_at desc', [userId, from]);

// The user's latest rows that have a height, newest first.
export const getRecentHeights = (userId, limit = 50, db = pool) =>
  rows(db, 'select position, height_mm, recorded_at from health where user_id = $1 and height_mm is not null order by recorded_at desc limit $2', [userId, limit]);
