// ===== Sit/stand decisions (pure: no database, no HTTP, no timers) =====
// Rules and chosen numbers: docs/health-logic.md.
// Times are milliseconds since the epoch. The clock is passed in, so tests can fake it.

export const DEFAULTS = {
  thresholdMm: 900,
  bufferMm: 30,
  settleMs: 120_000,
  moveEpsMm: 5,
  defaultSitMin: 45,
  escalateMin: 15,
  standGoalMin: 120,
};

// Reads the settings from env variables (strings), falling back to DEFAULTS.
export function configFromEnv(env = process.env) {
  const num = (name, fallback, scale = 1) => {
    const n = Number(env[name]);
    return env[name] !== undefined && env[name] !== '' && Number.isFinite(n) && n > 0 ? n * scale : fallback;
  };
  return {
    thresholdMm: num('HEALTH_THRESHOLD_MM', DEFAULTS.thresholdMm),
    bufferMm: num('HEALTH_BUFFER_MM', DEFAULTS.bufferMm),
    settleMs: num('HEALTH_SETTLE_S', DEFAULTS.settleMs, 1000),
    defaultSitMin: num('HEALTH_DEFAULT_SIT_MIN', DEFAULTS.defaultSitMin),
    escalateMin: num('HEALTH_ESCALATE_MIN', DEFAULTS.escalateMin),
    standGoalMin: num('HEALTH_STAND_GOAL_MIN', DEFAULTS.standGoalMin),
    moveEpsMm: DEFAULTS.moveEpsMm,
  };
}

// One tracker per desk. Feed it every height you read with observe(heightMm).
// config.now is the clock (default Date.now). seed = { position, since } restores the last known
// period (e.g. from the health table).
// observe returns { position, since } when a change of position has just been confirmed, else null.
export function createTracker(config = {}, seed = null) {
  const { thresholdMm, bufferMm, settleMs, moveEpsMm } = { ...DEFAULTS, ...config };
  const now = config.now ?? Date.now;
  let position = seed?.position ?? null; // confirmed position
  let since = seed?.since ?? null; // when the confirmed period started
  let raw = position; // last class seen outside the dead band (this is the hysteresis)
  let candidate = null; // { position, since }: a different class that is not yet confirmed
  let lastHeight = null;
  let lastMovedAt = null;

  return {
    observe(heightMm) {
      const t = now();
      const moved = lastHeight !== null && Math.abs(heightMm - lastHeight) > moveEpsMm;
      lastHeight = heightMm;
      if (moved) lastMovedAt = t;

      if (heightMm >= thresholdMm + bufferMm) raw = 'standing';
      else if (heightMm <= thresholdMm - bufferMm) raw = 'sitting';
      // else: dead band, keep the previous class

      if (raw === null || raw === position) {
        candidate = null;
        return null;
      }
      // A new class. The wait restarts when it is new and on every movement.
      if (candidate?.position !== raw) candidate = { position: raw, since: t };
      else if (moved) candidate.since = t;
      if (moved || t - candidate.since < settleMs) return null;

      position = raw;
      since = candidate.since;
      candidate = null;
      return { position, since };
    },
    snapshot: () => ({ position, since, lastMovedAt }),
  };
}

// What to tell the user now, or null. period = { position, since }, routine = active routine or null.
// Returns { action: 'stand' | 'sit', level, limitMinutes, minutesInPosition, source: 'routine' | 'default' }.
// level is 1 when the limit is reached and goes up by one for every escalateMin minutes over it (max 3),
// so the dashboard can start gentle and get firmer without storing anything.
export function dueReminder(period, routine, nowMs, config = {}) {
  if (!period?.position || period.since == null) return null;
  const { defaultSitMin, escalateMin } = { ...DEFAULTS, ...config };
  const sitting = period.position === 'sitting';
  const limitMinutes = routine ? (sitting ? routine.sit_minutes : routine.stand_minutes) : sitting ? defaultSitMin : null;
  if (!limitMinutes) return null;
  const minutesInPosition = Math.floor((nowMs - period.since) / 60_000);
  if (minutesInPosition < limitMinutes) return null;
  return {
    action: sitting ? 'stand' : 'sit',
    level: Math.min(3, 1 + Math.floor((minutesInPosition - limitMinutes) / escalateMin)),
    limitMinutes,
    minutesInPosition,
    source: routine ? 'routine' : 'default',
  };
}

// Sitting and standing minutes between startMs and nowMs from health rows (any order).
// The row before startMs (if any) must be included: it says what the user was doing at startMs.
export function minutesBetween(healthRows, startMs, nowMs) {
  const sorted = healthRows
    .map((r) => ({ position: r.position, t: new Date(r.recorded_at).getTime() }))
    .sort((a, b) => a.t - b.t);
  const ms = { sitting: 0, standing: 0 };
  sorted.forEach((row, i) => {
    const from = Math.max(row.t, startMs);
    const to = Math.min(sorted[i + 1]?.t ?? nowMs, nowMs);
    if (to > from) ms[row.position] += to - from;
  });
  return { sittingMinutes: Math.floor(ms.sitting / 60_000), standingMinutes: Math.floor(ms.standing / 60_000) };
}

// Share of the daily standing goal reached, in whole percent, capped at 100.
export function standGoalPercent(standingMinutes, config = {}) {
  const { standGoalMin } = { ...DEFAULTS, ...config };
  return Math.min(100, Math.floor((100 * standingMinutes) / standGoalMin));
}
