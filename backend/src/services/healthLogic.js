// Rules and numbers: docs/health-logic.md. The clock is passed in so tests can fake it.

import { countedMs } from './atDesk.js';

export const DEFAULTS = {
  thresholdMm: 900,
  bufferMm: 30,
  settleMs: 120_000,
  moveEpsMm: 5,
  defaultSitMin: 45,
  defaultStandMin: 45, // no routine: how long standing before "sit down"
  breakMin: 10, // no dashboard poll for this long = the person was away: the sit/stand clock restarts
  activeWindowMin: 5, // presence: input in the app or a desk move this recently counts as "active"
  presenceStaleMin: 30, // presence: an app heartbeat older than this is forgotten (not listed, status unknown)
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
    defaultStandMin: num('HEALTH_DEFAULT_STAND_MIN', DEFAULTS.defaultStandMin),
    breakMin: num('HEALTH_BREAK_MIN', DEFAULTS.breakMin),
    activeWindowMin: num('HEALTH_ACTIVE_WINDOW_MIN', DEFAULTS.activeWindowMin),
    presenceStaleMin: num('HEALTH_PRESENCE_STALE_MIN', DEFAULTS.presenceStaleMin),
    moveEpsMm: DEFAULTS.moveEpsMm,
  };
}

// One tracker per desk; observe(heightMm) returns { position, since } once a change is confirmed, else null.
export function createTracker(config = {}, seed = null) {
  const { thresholdMm, bufferMm, settleMs, moveEpsMm } = { ...DEFAULTS, ...config };
  const now = config.now ?? Date.now;
  let position = seed?.position ?? null; // confirmed position
  let since = seed?.since ?? null; // when the confirmed period started
  let raw = position; // last class seen outside the dead band (this is the hysteresis)
  let candidate = null; // { position, since }: a different class that is not yet confirmed
  let lastHeight = null;
  let lastMovedAt = null;
  let firstSeenAt = null;

  return {
    observe(heightMm) {
      const t = now();
      firstSeenAt ??= t;
      const moved = lastHeight !== null && Math.abs(heightMm - lastHeight) > moveEpsMm;
      lastHeight = heightMm;
      if (moved) lastMovedAt = t;

      if (heightMm >= thresholdMm + bufferMm) raw = 'standing';
      else if (heightMm <= thresholdMm - bufferMm) raw = 'sitting';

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
    snapshot: () => ({ position, since, lastMovedAt, firstSeenAt, lastHeight }),
  };
}

// Returns null or { action, limitMinutes, minutesInPosition, source: 'routine' | 'default' }.
export function dueReminder(period, routine, nowMs, config = {}) {
  if (!period?.position || period.since == null) return null;
  const { defaultSitMin, defaultStandMin } = { ...DEFAULTS, ...config };
  const sitting = period.position === 'sitting';
  const limitMinutes = routine ? (sitting ? routine.sit_minutes : routine.stand_minutes) : sitting ? defaultSitMin : defaultStandMin;
  if (!limitMinutes) return null;
  const minutesInPosition = Math.floor((nowMs - period.since) / 60_000);
  if (minutesInPosition < limitMinutes) return null;
  return {
    action: sitting ? 'stand' : 'sit',
    limitMinutes,
    minutesInPosition,
    source: routine ? 'routine' : 'default',
  };
}

// A poll gap of breakMin or more means the person was away, so the reminder clock restarts.
export function noteSeen(entry, nowMs, breakMin = DEFAULTS.breakMin) {
  const gap = entry ? nowMs - entry.lastSeenAt : 0;
  return { lastSeenAt: nowMs, breakEndedAt: gap >= breakMin * 60_000 ? nowMs : entry?.breakEndedAt ?? null };
}

// When the current stretch at the desk began: the later of the position change and the end of the last break.
export const atDeskSince = (sinceMs, breakEndedAt) => Math.max(sinceMs, breakEndedAt ?? 0);

// Counting starts at today's first row (or when the desk was first seen), so a desk left low overnight is not sitting.
export function minutesBetween(healthRows, startMs, nowMs, trackedSinceMs = null, desk = null) {
  const sorted = healthRows
    .map((r) => ({ position: r.position, t: new Date(r.recorded_at).getTime() }))
    .sort((a, b) => a.t - b.t);
  const firstToday = sorted.find((r) => r.t >= startMs)?.t;
  const countFrom = firstToday ?? (trackedSinceMs >= startMs ? trackedSinceMs : null);
  const ms = { sitting: 0, standing: 0 };
  if (countFrom !== null)
    sorted.forEach((row, i) => {
      const from = Math.max(row.t, countFrom);
      const to = Math.min(sorted[i + 1]?.t ?? nowMs, nowMs);
      if (to > from) ms[row.position] += countedMs(from, to, desk);
    });
  return { sittingMinutes: Math.floor(ms.sitting / 60_000), standingMinutes: Math.floor(ms.standing / 60_000) };
}

// Presets are in cm, the desk in mm, so convert and clamp; no preset gives 1100 mm.
export function standTargetMm(standingPreset) {
  const mm = Math.round(Number(standingPreset?.value) * 10);
  return Number.isFinite(mm) ? Math.min(1320, Math.max(680, mm)) : 1100;
}

// Only a fresh app heartbeat makes a person known, so desk movement alone never puts anyone on a list.
export function presenceStatus({ appAt = null, movedAt = null }, nowMs, config = {}) {
  const windowMs = (config.activeWindowMin ?? DEFAULTS.activeWindowMin) * 60_000;
  const staleMs = (config.presenceStaleMin ?? DEFAULTS.presenceStaleMin) * 60_000;
  const unknown = { status: 'unknown', source: null, minutesAgo: null };
  if (appAt === null || nowMs - appAt > staleMs) return unknown;
  const source = movedAt !== null && (appAt === null || movedAt > appAt) ? 'desk' : 'app';
  const age = Math.max(0, nowMs - (source === 'desk' ? movedAt : appAt));
  return { status: age < windowMs ? 'active' : 'idle', source, minutesAgo: Math.floor(age / 60_000) };
}
