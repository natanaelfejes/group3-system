// ===== Stats, favourite heights and presence model (pure: no database, no HTTP, no timers) =====
// Rules and chosen numbers: docs/health-logic.md. Times are milliseconds since the epoch, the clock is passed in.
import { kernelDensityEstimation, median } from 'simple-statistics';
import { countedMs } from './atDesk.js';

const MIN = 60_000;
export const MAX_PERIOD_MIN = 180; // a period longer than this is not counted beyond it (desk left alone overnight)
export const HISTORY_DAYS = 28; // how much history the stats and the recommendation read
export const MIN_TRACKED_MIN = 60; // a day with less is skipped by the streak and the recommendation
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const round5 = (x) => Math.round(x / 5) * 5;

// Rows (oldest first or not) -> [{ position, a, b, ms }] between fromMs and toMs, each period capped at 180 min.
// The row before fromMs supplies the position at fromMs. ms is the part of it that counts: with desk (the person's
// at-desk intervals, see atDesk.js makeDesk) only the time at the desk, else all of it.
export function periods(healthRows, fromMs, toMs, nowMs, capMin = MAX_PERIOD_MIN, desk = null) {
  const sorted = healthRows
    .map((r) => ({ position: r.position, t: new Date(r.recorded_at).getTime() }))
    .sort((x, y) => x.t - y.t);
  const out = [];
  sorted.forEach((row, i) => {
    // no cap when the desk data covers the period: time away is already left out
    const end = Math.min(sorted[i + 1]?.t ?? nowMs, nowMs, desk && desk.from <= row.t ? Infinity : row.t + capMin * MIN);
    const a = Math.max(row.t, fromMs);
    const b = Math.min(end, toMs);
    if (b > a) out.push({ position: row.position, a, b, ms: countedMs(a, b, desk) });
  });
  return out;
}

// Local midnights of the last n days, oldest first, today last.
export function dayStarts(nowMs, n) {
  const d = new Date(nowMs);
  return Array.from({ length: n }, (_, i) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - (n - 1 - i)).getTime());
}

export const dayLabel = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// One day: minutes sitting and standing, and how many times the position changed.
export function dailySummary(healthRows, dayStartMs, nowMs, desk = null) {
  const next = new Date(dayStartMs);
  const endMs = new Date(next.getFullYear(), next.getMonth(), next.getDate() + 1).getTime();
  const ms = { sitting: 0, standing: 0 };
  for (const p of periods(healthRows, dayStartMs, endMs, nowMs, MAX_PERIOD_MIN, desk)) ms[p.position] += p.ms;
  const sorted = [...healthRows].sort((x, y) => new Date(x.recorded_at) - new Date(y.recorded_at));
  const transitions = sorted.filter((r, i) => {
    const t = new Date(r.recorded_at).getTime();
    return i > 0 && t >= dayStartMs && t < endMs && sorted[i - 1].position !== r.position;
  }).length;
  return { sittingMin: Math.floor(ms.sitting / MIN), standingMin: Math.floor(ms.standing / MIN), transitions };
}

// Consecutive goal-met days ending yesterday, plus today if already met. days = oldest first, today last,
// each { sittingMin, standingMin }. A day with under 60 tracked minutes is skipped, it does not break the streak.
export function streak(days, goalMin) {
  const tracked = (d) => d.sittingMin + d.standingMin >= MIN_TRACKED_MIN;
  const today = days.at(-1);
  let n = today && tracked(today) && today.standingMin >= goalMin ? 1 : 0;
  for (let i = days.length - 2; i >= 0; i--) {
    if (!tracked(days[i])) continue;
    if (days[i].standingMin < goalMin) break;
    n++;
  }
  return n;
}

// P(standing) per hour 08..18. Beta-Binomial: prior mean = overall stand ratio, strength 60 min.
export function rhythmProfile(healthRows, fromMs, nowMs, strengthMin = 60, desk = null) {
  const stand = new Array(24).fill(0);
  const total = new Array(24).fill(0);
  for (const p of periods(healthRows, fromMs, nowMs, nowMs, MAX_PERIOD_MIN, desk))
    for (let t = p.a; t < p.b; ) {
      const d = new Date(t);
      const nextHour = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime();
      const end = Math.min(nextHour, p.b);
      const counted = countedMs(t, end, desk) / MIN;
      total[d.getHours()] += counted;
      if (p.position === 'standing') stand[d.getHours()] += counted;
      t = end;
    }
  const all = total.reduce((s, x) => s + x, 0);
  const mean = all ? stand.reduce((s, x) => s + x, 0) / all : 0;
  return Array.from({ length: 11 }, (_, i) => {
    const hour = 8 + i;
    return { hour, p: Math.round(((stand[hour] + mean * strengthMin) / (total[hour] + strengthMin)) * 1000) / 1000 };
  });
}

// Standing goal and sit-bout limit from the last 7 tracked days (before today). Rules: docs/health-logic.md.
// days = [{ sittingMin, standingMin, bouts }] oldest first, today last; bouts = lengths in minutes of that day's sitting
// periods. Baseline and sit limit read the same days.
export function recommendation(days) {
  const past = days.slice(0, -1).filter((d) => d.sittingMin + d.standingMin >= MIN_TRACKED_MIN).slice(-7);
  if (!past.length)
    return { goalMin: 120, sitBoutMin: 30, baselineMin: null, reason: 'This is the starting goal. Aim for 120 min of standing today.' };
  const baselineMin = Math.round(past.reduce((s, d) => s + d.standingMin, 0) / past.length);
  let goalMin = clamp(round5(baselineMin * 1.15 + 10), 60, 240);
  if (past.filter((d) => d.standingMin >= goalMin).length >= 5) goalMin = Math.min(240, goalMin + 15);
  const bouts = past.flatMap((d) => d.bouts ?? []);
  const sitBoutMin = bouts.length ? clamp(round5(median(bouts) * 0.8), 20, 45) : 30;
  return { goalMin, sitBoutMin, baselineMin, reason: `You stood ${baselineMin} min a day on average last week. Aim for ${goalMin} today.` };
}

// The whole GET /api/stats answer from HISTORY_DAYS days of rows (oldest first or not). nDays = 7 or 28.
// The goal of today is used for every day, so a changed goal moves the whole history with it.
export function buildStats(healthRows, nowMs, nDays, desk = null) {
  const starts = dayStarts(nowMs, HISTORY_DAYS);
  const all = starts.map((s) => ({ s, ...dailySummary(healthRows, s, nowMs, desk), bouts: [] }));
  // a sitting bout belongs to the day it starts on
  for (const p of periods(healthRows, starts[0], nowMs, nowMs, MAX_PERIOD_MIN, desk))
    if (p.position === 'sitting' && p.ms > 0) all.findLast((d) => d.s <= p.a).bouts.push(p.ms / MIN);
  const recommendationNow = recommendation(all);
  const { goalMin } = recommendationNow;
  return {
    goalMin,
    recommendation: recommendationNow,
    days: all.slice(-nDays).map((d) => ({
      day: dayLabel(d.s),
      sittingMin: d.sittingMin,
      standingMin: d.standingMin,
      transitions: d.transitions,
      goalMet: d.standingMin >= goalMin,
    })),
    streak: streak(all, goalMin),
    rhythm: rhythmProfile(healthRows, starts[0], nowMs, 60, desk),
  };
}

// Grid mode of a Gaussian KDE (bandwidth 15 mm, 5 mm steps, 600-1400 mm, the range of the column) per position, null under 3 samples.
// samples = [{ position, height_mm, recorded_at? }]. With desk, a sample counts only if the person was at the desk
// within 2 min of it (the row time is when the change began).
export function favouriteHeights(samples, desk = null) {
  if (desk) samples = samples.filter((s) => !s.recorded_at || countedMs(new Date(s.recorded_at).getTime() - 2 * MIN, new Date(s.recorded_at).getTime() + 2 * MIN, desk) > 0);
  const one = (position) => {
    const x = samples.filter((s) => s.position === position && s.height_mm != null).map((s) => s.height_mm);
    if (x.length < 3) return null;
    const f = kernelDensityEstimation(x, 'gaussian', 15);
    let best = 600;
    for (let mm = 600; mm <= 1400; mm += 5) if (f(mm) > f(best)) best = mm;
    return { mm: best, n: x.length };
  };
  return { sit: one('sitting'), stand: one('standing') };
}

// Most recent recorded height that differs from the current one by more than 20 mm, or null.
// rows = newest first, { height_mm }.
export function previousHeight(rows, currentMm) {
  if (currentMm == null) return null;
  return rows.find((r) => r.height_mm != null && Math.abs(r.height_mm - currentMm) > 20)?.height_mm ?? null;
}

// ===== Presence: HMM forward filter, 30 s ticks =====
// States AWAY, ACTIVE, IDLE. Observations: app state (active / idle / locked) and "desk moved this tick".
// A missing observation has likelihood 1. Numbers: docs/health-logic.md.
const TRANSITION = [
  [0.98, 0.015, 0.005],
  [0.01, 0.95, 0.04],
  [0.02, 0.03, 0.95],
];
const APP = { active: [0.02, 0.85, 0.05], idle: [0.6, 0.1, 0.8], locked: [0.38, 0.05, 0.15] };
const MOVED = [0.002, 0.03, 0.03];
export const UNIFORM = [1 / 3, 1 / 3, 1 / 3];
const NAMES = ['away', 'active', 'idle'];

// belief = [pAway, pActive, pIdle], obs = { app?: 'active' | 'idle' | 'locked', moved?: boolean }. Returns the new belief.
export function hmmStep(belief, obs = {}) {
  const next = [0, 1, 2].map((j) => belief.reduce((s, b, i) => s + b * TRANSITION[i][j], 0));
  for (let j = 0; j < 3; j++) next[j] *= (APP[obs.app]?.[j] ?? 1) * (obs.moved ? MOVED[j] : 1);
  const sum = next.reduce((s, x) => s + x, 0);
  return next.map((x) => x / sum);
}

// What to show. shown = the state shown so far (index or null). A new state is shown only at posterior >= 0.8;
// "uncertain" when the shown state is under 0.6, or when the app has been silent for 4 ticks (2 min): a missing
// observation alone only fades the belief slowly (0.64 after 5 min), which would keep showing a stale state.
// Returns { shown, state, confidence }, pass shown back in next time.
export function presenceDecision(belief, shown = null, silentTicks = 0) {
  const best = belief.indexOf(Math.max(...belief));
  if (belief[best] >= 0.8) shown = best;
  const p = belief[shown ?? best];
  const unsure = shown === null || p < 0.6 || silentTicks >= 4;
  return { shown, state: unsure ? 'uncertain' : NAMES[shown], confidence: Math.round(p * 100) / 100 };
}
