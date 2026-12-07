// ===== reminder_events table (backend/sql/003-reminder-events.sql) =====
// One row per sit reminder. If the table does not exist yet (code deployed before the SQL was run), the functions
// here return null instead of throwing and warn once, and reminders fall back to the fixed and personal limits.
import { pool } from '../db.js';
import { rows } from './helpers.js';
import { ARMS, rewardOutcome } from '../services/adaptive.js';
import { countedMs } from '../services/atDesk.js';

let warned = false;
async function orNull(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err.code !== '42P01' && err.code !== '42703') throw err;
    if (!warned) console.warn('reminder_events is missing: run backend/sql/003-reminder-events.sql. Adaptive reminders are off.');
    warned = true;
    return null;
  }
}

// A stand is only known once the monitor has settled (2 min) and written the row, so wait 15 min, not 10.
const RESOLVE_AFTER = '15 minutes';

// Fills in stood_within_10 for old enough events, from the health rows, then returns
// { resolved, arms: { [armMin]: { wins, losses } } } (resolved counts events at any limit, so the 10 are reached even while the 45 min or personal limit is in use; arms only the ARMS).
// null when the table is missing.
// desk = the person's at-desk intervals (atDesk.js makeDesk) or null: a reminder whose 10 min were mostly spent away
// is left out of the learning (rewardOutcome). loadDesk(fromMs) gets the desk once the oldest pending event is known.
// Every event is resolved once: a null result is final (resolved = true), not asked again.
export const getArmStats = (userId, { desk = null, loadDesk = null } = {}, db = pool) =>
  orNull(async () => {
    const pending = await rows(
      db,
      `select e.id, e.fired_at,
              exists (select 1 from health h where h.user_id = e.user_id and h.position = 'standing'
                        and h.recorded_at > e.fired_at and h.recorded_at <= e.fired_at + interval '10 minutes') as stood
         from reminder_events e
        where e.user_id = $1 and not e.resolved and e.fired_at < now() - interval '${RESOLVE_AFTER}'`,
      [userId],
    );
    if (loadDesk && pending.length) desk = await loadDesk(Math.min(...pending.map((e) => new Date(e.fired_at).getTime())));
    for (const e of pending) {
      const from = new Date(e.fired_at).getTime();
      const result = rewardOutcome({
        stood: e.stood,
        deskMs: countedMs(from, from + 10 * 60_000, desk),
        tracked: !!desk && from >= desk.from,
      });
      await db.query('update reminder_events set stood_within_10 = $2, resolved = true where id = $1', [e.id, result]);
    }
    const found = await rows(
      db,
      `select arm_min, count(*) filter (where stood_within_10)::int as wins, count(*) filter (where not stood_within_10)::int as losses
         from reminder_events where user_id = $1 and stood_within_10 is not null group by arm_min`,
      [userId],
    );
    const arms = {};
    let resolved = 0;
    for (const r of found) {
      resolved += r.wins + r.losses;
      if (ARMS.includes(r.arm_min)) arms[r.arm_min] = { wins: r.wins, losses: r.losses };
    }
    return { resolved, arms };
  });

// Records that a reminder fired. A second call for the same bout (same fired_at) does nothing.
export const recordReminder = (userId, firedAt, armMin, db = pool) =>
  orNull(() =>
    db.query('insert into reminder_events (user_id, fired_at, arm_min) values ($1, $2, $3) on conflict (user_id, fired_at) do nothing', [userId, firedAt, armMin]),
  );

export const getReminderEvents = (userId, db = pool) =>
  orNull(() => rows(db, 'select fired_at, arm_min, stood_within_10 from reminder_events where user_id = $1 order by fired_at', [userId]));
