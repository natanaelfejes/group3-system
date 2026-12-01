// ===== presence_intervals table (backend/sql/005-presence-intervals.sql) =====
// If the table does not exist yet, the functions return null (and warn once), so everything keeps today's behaviour.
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

// One multi-row insert. Returns the number written, or null when the table is missing.
export const insertIntervals = (list, db = pool) =>
  list.length
    ? orNull(async () => {
        const values = list.flatMap((i) => [i.userId, new Date(i.a), new Date(i.b)]);
        const marks = list.map((_, k) => `($${3 * k + 1}::uuid, $${3 * k + 2}::timestamptz, $${3 * k + 3}::timestamptz)`).join(', ');
        // join users: a heartbeat for an id that is not a user (there is no login yet) is dropped, not a failed batch
        await db.query(
          `insert into presence_intervals (user_id, started_at, ended_at)
             select v.u, v.s, v.e from (values ${marks}) as v(u, s, e) join users on users.user_id = v.u where v.e > v.s`,
          values,
        );
        return list.length;
      })
    : 0;

export const exportIntervals = (userId, db = pool) =>
  orNull(() => rows(db, 'select started_at, ended_at from presence_intervals where user_id = $1 order by started_at', [userId]));
