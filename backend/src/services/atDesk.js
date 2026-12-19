// The live "at desk" signal, in memory only (nothing is stored). Rules: docs/health-logic.md.
import { DEFAULTS } from './healthLogic.js';

const MIN = 60_000;
export const SILENT_MS = 2 * MIN; // no heartbeat for this long = away
export const IDLE_AWAY_MS = 5 * MIN; // idle for this long = away
const MAX_USERS = 5000;

// rec = { state: 'active' | 'idle' | 'locked', stateSince, lastBeatAt }. Returns { present, awaySince (ms, or null if present) }.
export function deskStatus(rec, nowMs) {
  const stateEnd = rec.state === 'locked' ? rec.stateSince : rec.state === 'idle' ? rec.stateSince + IDLE_AWAY_MS : Infinity;
  const present = nowMs < stateEnd && nowMs - rec.lastBeatAt < SILENT_MS;
  // away from the end of the idle (or lock) while beats still come, from the last beat once they stop
  const silent = nowMs - rec.lastBeatAt >= SILENT_MS;
  return { present, awaySince: present ? null : Math.min(stateEnd, silent ? rec.lastBeatAt : Infinity) };
}

// 'at_desk' | 'away' | 'break'
export function deskLabel(rec, nowMs, breakMin) {
  const { present, awaySince } = deskStatus(rec, nowMs);
  return present ? 'at_desk' : nowMs - awaySince >= breakMin * MIN ? 'break' : 'away';
}

// One record per user who sends heartbeats. now is the clock.
export function createAtDesk(now = Date.now, breakMin = DEFAULTS.breakMin) {
  const recs = new Map(); // userId -> { state, stateSince, lastBeatAt, lastActiveAt, breakEndedAt (ms or null) }

  return {
    // idleMs: how long the browser says the person was already idle when the state changed (its detector fires late)
    beat(userId, state = 'active', idleMs = 0) {
      const t = now();
      let rec = recs.get(userId);
      if (!rec) rec = { state: null, stateSince: t, lastBeatAt: t, lastActiveAt: t, breakEndedAt: null }; // null: the state is set below, with idleMs
      const before = deskStatus(rec, t);
      if (state === 'active') rec.lastActiveAt = t; // idle and locked beats are not input
      recs.delete(userId); // re-insert: the oldest entry comes first
      recs.set(userId, rec);
      if (rec.state !== state) {
        rec.state = state;
        rec.stateSince = state === 'idle' ? t - Math.min(Math.max(idleMs, 0), IDLE_AWAY_MS) : t;
      }
      rec.lastBeatAt = t;
      // back after a break: the reminder clock starts again here
      if (!before.present && deskStatus(rec, t).present && t - before.awaySince >= breakMin * MIN) rec.breakEndedAt = t;
      if (recs.size > MAX_USERS) recs.delete(recs.keys().next().value);
    },
    forget: (userId) => recs.delete(userId), // sharing switched off, or the user's data was erased
    get: (userId) => recs.get(userId),
    all: () => [...recs], // [[userId, rec], ...]
  };
}
