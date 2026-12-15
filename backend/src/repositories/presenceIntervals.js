// ===== presence_intervals table (backend/sql/005-presence-intervals.sql) =====
// If the table does not exist yet, the functions return null (and warn once), and presence falls back to desk-height tracking.
import { pool } from '../db.js';
import { rows } from './helpers.js';

let warned = false;
export async function orNull(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err.code !== '42P01') throw err;
    if (!warned) console.warn('presence_intervals is missing: run backend/sql/005-presence-intervals.sql. Stats count desk height time only.');
    warned = true;
    return null;
  }
}

// The user's stored intervals that touch [fromMs, toMs], as [{ a, b }] in ms. null when the table is missing.
export const getIntervals = (userId, fromMs, toMs, db = pool) =>
  orNull(async () =>
    (await rows(db, 'select started_at, ended_at from presence_intervals where user_id = $1 and ended_at > $2 and started_at < $3 order by started_at', [userId, new Date(fromMs), new Date(toMs)]))
      .map((r) => ({ a: new Date(r.started_at).getTime(), b: new Date(r.ended_at).getTime() })),
  );

// Their earliest start and latest end ever, { first, last } in ms (null each when there is none). null when the table is missing.
export const getBounds = (userId, db = pool) =>
  orNull(async () => {
    const r = (await rows(db, 'select min(started_at) as first, max(ended_at) as last from presence_intervals where user_id = $1', [userId]))[0];
    return { first: r.first && new Date(r.first).getTime(), last: r.last && new Date(r.last).getTime() };
  });

// Many users' intervals touching [fromMs, toMs] in one query: Map userId -> [{ a, b }]. null when the table is missing.
export const getIntervalsMany = (userIds, fromMs, toMs, db = pool) =>
  orNull(async () => {
    const out = new Map();
    const found = await rows(db, 'select user_id, started_at, ended_at from presence_intervals where user_id = any($1::uuid[]) and ended_at > $2 and started_at < $3', [userIds, new Date(fromMs), new Date(toMs)]);
    for (const r of found) out.set(r.user_id, [...(out.get(r.user_id) ?? []), { a: new Date(r.started_at).getTime(), b: new Date(r.ended_at).getTime() }]);
    return out;
  });

// One multi-row upsert: an interval already stored with the same start (a checkpoint) gets the later end.
// Returns the number written, or null when the table is missing.
export const insertIntervals = async (list, db = pool) => {
  const latest = new Map(); // one row per (user, start): Postgres cannot update a row twice in one statement
  for (const i of list) {
    const key = `${i.userId}|${i.a}`;
    if (!latest.has(key) || latest.get(key).b < i.b) latest.set(key, i);
  }
  const unique = [...latest.values()];
  return unique.length
    ? orNull(async () => {
        const values = unique.flatMap((i) => [i.userId, new Date(i.a), new Date(i.b)]);
        const marks = unique.map((_, k) => `($${3 * k + 1}::uuid, $${3 * k + 2}::timestamptz, $${3 * k + 3}::timestamptz)`).join(', ');
        // join users: a heartbeat for an id that is not a user (deleted in the meantime) is dropped, not a failed batch
        await db.query(
          `insert into presence_intervals (user_id, started_at, ended_at)
             select v.u, v.s, v.e from (values ${marks}) as v(u, s, e) join users on users.user_id = v.u where v.e > v.s
           on conflict (user_id, started_at) do update set ended_at = greatest(presence_intervals.ended_at, excluded.ended_at)`,
          values,
        );
        return unique.length;
      })
    : 0;
};

export const PRESENCE_KEEP_DAYS = 90;

// Retention: drops intervals that ended more than `days` ago. Returns the count, or null when the table is missing.
export const purgeOlderThan = (days, db = pool) =>
  orNull(async () => (await db.query('delete from presence_intervals where ended_at < now() - make_interval(days => $1)', [days])).rowCount);

export const exportIntervals = (userId, db = pool) =>
  orNull(() => rows(db, 'select started_at, ended_at from presence_intervals where user_id = $1 order by started_at', [userId]));
