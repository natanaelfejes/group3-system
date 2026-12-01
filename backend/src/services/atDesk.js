// ===== One "at desk" signal (pure maths + an in-memory tracker) =====
// Present: the heartbeat says active, or idle for under 5 min, and not locked, and a beat came within 2 min.
// Away: locked, idle for 5 min or more, or no beat for 2 min or more. A break is away for breakMin (10) or more.
// A short absence pauses the clock, a break resets it. Intervals are { a, b } in ms. Rules: docs/health-logic.md.

const MIN = 60_000;
export const SILENT_MS = 2 * MIN; // no heartbeat for this long = away
export const IDLE_AWAY_MS = 5 * MIN; // idle for this long = away
export const MERGE_GAP_MS = 2 * MIN; // gaps shorter than this do not split an interval
const MAX_USERS = 5000;
export const FLUSH_MS = 5 * MIN; // closed intervals are written to the database in one batch this often

// rec = { state: 'active' | 'idle' | 'locked', stateSince, lastBeatAt }. Returns { present, awaySince (ms, or null if present) }.
export function deskStatus(rec, nowMs) {
  const stateEnd = rec.state === 'locked' ? rec.stateSince : rec.state === 'idle' ? rec.stateSince + IDLE_AWAY_MS : Infinity;
  const present = nowMs < stateEnd && nowMs - rec.lastBeatAt < SILENT_MS;
  return { present, awaySince: present ? null : Math.min(stateEnd, rec.lastBeatAt) };
}

// 'at_desk' | 'away' | 'break'
export function deskLabel(rec, nowMs, breakMin) {
  const { present, awaySince } = deskStatus(rec, nowMs);
  return present ? 'at_desk' : nowMs - awaySince >= breakMin * MIN ? 'break' : 'away';
}

// Sorted, with gaps shorter than gapMs closed up.
export function mergeIntervals(list, gapMs = MERGE_GAP_MS) {
  const out = [];
  for (const i of [...list].sort((x, y) => x.a - y.a))
    if (out.length && i.a - out.at(-1).b < gapMs) out.at(-1).b = Math.max(out.at(-1).b, i.b);
    else out.push({ ...i });
  return out;
}

// desk = { intervals (merged), from } or null. from = the first interval start: before it nothing was tracked, so
// the old rule (count all) applies. Null (no data, or the table is missing) counts everything.
export const makeDesk = (list) => {
  const intervals = mergeIntervals(list);
  return intervals.length ? { intervals, from: intervals[0].a } : null;
};

// Milliseconds in [a, b) that count: all of it before desk.from, the overlap with the intervals after.
export function countedMs(a, b, desk) {
  if (!desk) return Math.max(0, b - a);
  let ms = Math.max(0, Math.min(b, desk.from) - a);
  for (const i of desk.intervals) ms += Math.max(0, Math.min(b, i.b) - Math.max(a, i.a, desk.from));
  return ms;
}

// The current stretch at the desk: intervals since sinceMs, up to nowMs. A gap of breakMs or more (also the open gap
// up to now) starts over; a shorter one only pauses the count. Returns { atDeskMs, breakEndedAt } where breakEndedAt is
// when the person came back after the last break in the stretch (null if none).
export function atDeskStretch(list, sinceMs, nowMs, breakMs) {
  const clipped = mergeIntervals(list, 1)
    .map((i) => ({ a: Math.max(i.a, sinceMs), b: Math.min(i.b, nowMs) }))
    .filter((i) => i.b > i.a);
  if (clipped.length && nowMs - clipped.at(-1).b >= breakMs) return { atDeskMs: 0, breakEndedAt: null }; // on a break now
  let start = 0;
  for (let k = 1; k < clipped.length; k++) if (clipped[k].a - clipped[k - 1].b >= breakMs) start = k;
  const kept = clipped.slice(start);
  return { atDeskMs: kept.reduce((s, i) => s + i.b - i.a, 0), breakEndedAt: start > 0 ? kept[0].a : null };
}

// In-memory tracker, one record per user who sends heartbeats. now is the clock.
export function createAtDesk(now = Date.now) {
  const recs = new Map(); // userId -> { state, stateSince, lastBeatAt, open: ms | null, pending: {a,b} | null }
  const queue = []; // closed intervals, not yet written: { userId, a, b }

  function observe(userId, rec, t) {
    const { present, awaySince } = deskStatus(rec, t);
    if (present && rec.open === null) {
      if (rec.pending && t - rec.pending.b < MERGE_GAP_MS) {
        rec.open = rec.pending.a; // a short gap: carry on with the same interval
        rec.pending = null;
      } else {
        if (rec.pending) queue.push({ userId, ...rec.pending });
        rec.pending = null;
        rec.open = t;
      }
    } else if (!present && rec.open !== null) {
      rec.pending = { a: rec.open, b: Math.max(rec.open, awaySince) };
      rec.open = null;
    }
    if (rec.pending && rec.open === null && t - rec.pending.b >= MERGE_GAP_MS) {
      queue.push({ userId, ...rec.pending });
      rec.pending = null;
    }
  }

  const close = (userId, rec, t) => {
    if (rec.open !== null) rec.pending = { a: rec.open, b: Math.max(rec.open, t) };
    rec.open = null;
    if (rec.pending) queue.push({ userId, ...rec.pending });
    rec.pending = null;
  };

  return {
    beat(userId, state = 'active') {
      const t = now();
      let rec = recs.get(userId);
      if (!rec) rec = { state, stateSince: t, lastBeatAt: t, open: null, pending: null };
      recs.delete(userId); // re-insert: the oldest entry comes first
      recs.set(userId, rec);
      if (rec.state !== state) {
        rec.state = state;
        rec.stateSince = t;
      }
      observe(userId, rec, t); // first with the old lastBeatAt, so a long silence closes the interval where it ended
      rec.lastBeatAt = t;
      observe(userId, rec, t);
      if (recs.size > MAX_USERS) {
        const [oldest, r] = recs.entries().next().value;
        close(oldest, r, t);
        recs.delete(oldest);
      }
    },
    remove(userId) { // sharing switched off
      const rec = recs.get(userId);
      if (rec) close(userId, rec, now());
      recs.delete(userId);
    },
    forget(userId) { // the user's data was erased: write nothing
      recs.delete(userId);
      for (let i = queue.length - 1; i >= 0; i--) if (queue[i].userId === userId) queue.splice(i, 1);
    },
    known: (userId) => recs.has(userId),
    // Re-evaluate everyone (heartbeats stop when a laptop closes, so time has to move the state)
    tick() {
      const t = now();
      for (const [userId, rec] of recs) observe(userId, rec, t);
    },
    // The closed intervals waiting to be written (empties the queue). putBack if the write failed.
    takeQueue: () => queue.splice(0),
    putBack: (rows) => queue.push(...rows),
    // Not yet stored: the queue, a pending one and the open one (up to now), as { a, b }
    memory(userId) {
      const rec = recs.get(userId);
      const out = queue.filter((q) => q.userId === userId).map(({ a, b }) => ({ a, b }));
      if (rec?.pending) out.push({ ...rec.pending });
      if (rec?.open != null) out.push({ a: rec.open, b: now() });
      return out;
    },
    // 'at_desk' | 'away' | 'break', or null if the user sends no heartbeat
    label: (userId, breakMin) => (recs.has(userId) ? deskLabel(recs.get(userId), now(), breakMin) : null),
  };
}
