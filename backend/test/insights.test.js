// Tests for the pure insight functions (services/insights.js) and the presence filter in the memory store.
// No database, no network. Times are built from local dates, so the tests do not depend on the time zone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { periods, dayStarts, dailySummary, streak, rhythmProfile, recommendation, buildStats, favouriteHeights, previousHeight, hmmStep, presenceDecision, UNIFORM } from '../src/services/insights.js';
import { makeDesk } from '../src/services/atDesk.js';
import { runCases } from './cases.js';

const MIN = 60_000;
const iv = (a, b) => ({ a, b });
const at = (d, h, m = 0) => new Date(2026, 10, d, h, m).getTime(); // 2026-11-<d> h:m local
const row = (position, t, height_mm = null) => ({ position, recorded_at: new Date(t).toISOString(), height_mm });
const DAY = at(25, 0);
const NOW = at(26, 18);

test("The daily summary counts sitting and standing minutes and transitions, caps a period at 180, splits at midnight and stops an open period at now.", () => runCases([
  ['dailySummary: minutes per position, transitions count only real changes', () => {
    const rows = [row('sitting', at(25, 9)), row('standing', at(25, 10)), row('sitting', at(25, 10, 45)), row('standing', at(25, 11))];
    const d = dailySummary(rows, DAY, NOW);
    assert.deepEqual(d, { sittingMin: 60 + 15, standingMin: 45 + 180, transitions: 3 }); // the open last period is capped at 180
  }],
  ['dailySummary: one period never counts more than 180 min, a period over midnight counts on both days', () => {
    const rows = [row('sitting', at(25, 8)), row('standing', at(25, 22))];
    const day1 = dailySummary(rows, DAY, NOW);
    assert.equal(day1.sittingMin, 180); // 14 h of sitting counted as 3 h
    assert.equal(day1.standingMin, 120); // 22:00 to midnight
    const day2 = dailySummary(rows, at(26, 0), NOW);
    assert.equal(day2.standingMin, 60); // 00:00 to 01:00, the 180 min cap
    assert.equal(day2.transitions, 0);
  }],
  ['dailySummary: no rows is zero, the open period stops at now', () => {
    assert.deepEqual(dailySummary([], DAY, NOW), { sittingMin: 0, standingMin: 0, transitions: 0 });
    assert.equal(dailySummary([row('standing', at(26, 17))], at(26, 0), NOW).standingMin, 60);
  }],
  ['periods: the row before the window gives the position at its start', () => {
    const p = periods([row('sitting', at(25, 23)), row('standing', at(26, 0, 30))], at(26, 0), at(26, 1), NOW);
    assert.deepEqual(p.map((x) => [x.position, (x.b - x.a) / MIN]), [['sitting', 30], ['standing', 30]]);
  }],
  ['dayStarts: local midnights, oldest first, today last', () => {
    const s = dayStarts(at(26, 15), 3);
    assert.deepEqual(s, [at(24, 0), at(25, 0), at(26, 0)]);
  }],
]));

const day = (standingMin, sittingMin = 300, bouts = []) => ({ standingMin, sittingMin, bouts });

test("The streak counts days up to yesterday plus today and breaks on a missed day or a day under 60 minutes.", () => runCases([
  ['streak: counts days ending yesterday, plus today when already met', () => {
    assert.equal(streak([day(130), day(130), day(130), day(10)], 120), 3);
    assert.equal(streak([day(130), day(130), day(130), day(130)], 120), 4);
  }],
  ['streak: a missed day breaks it, a day with under 60 tracked minutes is skipped', () => {
    assert.equal(streak([day(130), day(20), day(130), day(0)], 120), 1);
    assert.equal(streak([day(130), day(10, 20), day(130), day(0)], 120), 2); // 30 tracked min: skipped
    assert.equal(streak([], 120), 0);
  }],
]));

test("The rhythm profile shows when in the day a person sits and stands, with or without desk data.", () => runCases([
  ['rhythmProfile: 11 hours from 08 to 18, no data is 0, a stand-heavy hour is higher', () => {
    const empty = rhythmProfile([], DAY, NOW);
    assert.equal(empty.length, 11);
    assert.deepEqual([empty[0].hour, empty[10].hour], [8, 18]);
    assert.ok(empty.every((h) => h.p === 0));
    const rows = [row('sitting', at(25, 8)), row('standing', at(25, 10)), row('sitting', at(25, 11))];
    const r = rhythmProfile(rows, DAY, NOW);
    const p = (h) => r.find((x) => x.hour === h).p;
    assert.ok(p(10) > p(8), `10:00 ${p(10)} should beat 08:00 ${p(8)}`);
    assert.equal(p(10), Math.round(((60 + (60 / 360) * 60) / (60 + 60)) * 1000) / 1000); // prior mean = 60 stand of 360 tracked
  }],
  ['rhythmProfile: with desk data a long period is not cut at 180 min', () => {
    const rows = [row('standing', at(25, 8)), row('sitting', at(25, 12))];
    const desk = makeDesk([{ a: at(25, 8), b: at(25, 15) }]); // at the desk 08:00-15:00 only
    const p14 = rhythmProfile(rows, DAY, NOW, 60, desk).find((x) => x.hour === 14).p;
    assert.equal(p14, 0.286); // 4 h standing of 7 h tracked is the prior; without desk data the standing period would stop at 11:00 and give 0.25
  }],
]));

test("The recommendation steps the sit limit gradually within its clamps, gives nothing without data, and uses the same days as the bout limit.", () => runCases([
  ['recommendation: no data is the starting goal', () => {
    const r = recommendation([day(0, 0)], []);
    assert.deepEqual([r.goalMin, r.sitBoutMin, r.baselineMin], [120, 30, null]);
    assert.match(r.reason, /starting goal/);
  }],
  ['recommendation: a gradual step above the baseline, skipping days under 60 tracked minutes and today', () => {
    const days = [day(95, 300, [60]), day(95, 300, [50]), day(0, 20, [5]), day(95, 300, [40]), day(500, 10, [1])]; // last = today, ignored
    const r = recommendation(days);
    assert.equal(r.baselineMin, 95);
    assert.equal(r.goalMin, 120); // 95 * 1.15 + 10 = 119.25, rounded to 5
    assert.equal(r.sitBoutMin, 40); // median 50 * 0.8
    assert.equal(r.reason, 'You stood 95 min a day on average last week. Aim for 120 today.');
  }],
  ['recommendation: one more step with 5 of 7 days met, never above 240 or below 60, bout limits clamp to 20-45', () => {
    const met = Array.from({ length: 7 }, () => day(130)); // goal = round5(130 * 1.15 + 10) = 160, none met
    assert.equal(recommendation([...met, day(0)]).goalMin, 160);
    const mixed = [day(200), day(200), day(200), day(200), day(200), day(0), day(0), day(0)]; // baseline 143 -> goal 175, 5 days met
    const r = recommendation(mixed);
    assert.equal(r.baselineMin, 143);
    assert.equal(r.goalMin, 190); // 175 plus one step of 15
    assert.equal(recommendation([day(200), day(200), day(200), day(200), day(0), day(0), day(0), day(0)]).goalMin, 140); // baseline 114, 4 days met: no step
    assert.equal(recommendation([day(400), day(0)]).goalMin, 240);
    assert.equal(recommendation([day(5), day(0)]).goalMin, 60);
    assert.equal(recommendation([day(95, 300, [10, 12]), day(0)]).sitBoutMin, 20);
    assert.equal(recommendation([day(95, 300, [150]), day(0)]).sitBoutMin, 45);
  }],
  ['recommendation: the bout limit uses the same days as the baseline, not older, untracked or today bouts', () => {
    const old = Array.from({ length: 3 }, () => day(95, 300, [200])); // older than the last 7 tracked days
    const week = Array.from({ length: 7 }, () => day(95, 300, [30]));
    const r = recommendation([...old, day(0, 20, [200]), ...week, day(0, 300, [200])]); // an untracked day and today in between
    assert.equal(r.sitBoutMin, 25); // median 30 * 0.8 = 24, rounded to 5
  }],
]));

test("buildStats returns the stats shape and never takes the sit limit from today.", () => runCases([
  ['buildStats: shape, goal from the recommendation applied to every day, 7 or 28 days', () => {
    const rows = [row('sitting', at(25, 9)), row('standing', at(25, 10)), row('sitting', at(25, 11, 30))];
    const s = buildStats(rows, NOW, 7);
    assert.equal(s.days.length, 7);
    assert.equal(buildStats(rows, NOW, 28).days.length, 28);
    assert.deepEqual(s.days.at(-2), { day: '2026-11-25', sittingMin: 60 + 180, standingMin: 90, transitions: 2, goalMet: false });
    assert.equal(s.days.at(-1).day, '2026-11-26');
    assert.equal(s.goalMin, s.recommendation.goalMin);
    assert.equal(s.rhythm.length, 11);
    assert.equal(s.streak, 0);
  }],
  ['buildStats: the sit limit comes from the bouts of the baseline days, not from today', () => {
    const rows = [];
    for (let d = 1; d <= 7; d++) for (const [h, m, p] of [[9, 0, 'sitting'], [9, 30, 'standing'], [10, 0, 'sitting'], [10, 30, 'standing']]) rows.push(row(p, at(26 - d, h, m)));
    // today: 20 short sits of 10 min. They are not in the baseline days, so they must not move the limit.
    for (let i = 0; i < 40; i++) rows.push(row(i % 2 ? 'standing' : 'sitting', at(26, 6, i * 10) ));
    assert.equal(buildStats(rows, NOW, 7).recommendation.sitBoutMin, 25); // median 30 min * 0.8 = 24
  }],
]));

const sample = (position, ...mm) => mm.map((height_mm) => ({ position, height_mm }));

test("Favourite heights are the most used heights in 600 to 1400 mm, ignore heights set while away, and previousHeight returns the one before.", () => runCases([
  ['favouriteHeights: mode of the density, null under 3 samples, outliers do not win', () => {
    const f = favouriteHeights([...sample('sitting', 740, 742, 745, 744, 741, 900), ...sample('standing', 1100, 1105)]);
    assert.ok(Math.abs(f.sit.mm - 743) <= 5, `sit ${f.sit.mm}`);
    assert.equal(f.sit.n, 6);
    assert.equal(f.stand, null);
    assert.deepEqual(favouriteHeights([]), { sit: null, stand: null });
    assert.equal(favouriteHeights([{ position: 'sitting', height_mm: null }, ...sample('sitting', 700, 700)]).sit, null); // nulls are not samples
  }],
  ['favouriteHeights: the whole column range 600-1400 mm can win', () => {
    const f = favouriteHeights([...sample('sitting', 600, 605, 610), ...sample('standing', 1390, 1395, 1400)]);
    assert.ok(f.sit.mm <= 610 && f.stand.mm >= 1390, `${f.sit.mm} ${f.stand.mm}`);
  }],
  ['previousHeight: newest height more than 20 mm from the current one, else null', () => {
    const rows = [740, 745, 1100, 742].map((height_mm) => ({ height_mm })); // newest first
    assert.equal(previousHeight(rows, 745), 1100);
    assert.equal(previousHeight(rows, 1100), 740);
    assert.equal(previousHeight([{ height_mm: 765 }, { height_mm: 800 }], 745), 800); // exactly 20 mm away is the same height
    assert.equal(previousHeight([{ height_mm: 750 }, { height_mm: null }], 745), null);
    assert.equal(previousHeight(rows, null), null);
    assert.equal(previousHeight([], 700), null);
  }],
  ['favourite heights: heights set while away are not learned', () => {
    const s = (position, mm, t) => ({ position, height_mm: mm, recorded_at: new Date(t).toISOString() });
    const desk = makeDesk([iv(at(25, 9), at(25, 10))]);
    const samples = [s('sitting', 740, at(25, 9, 10)), s('sitting', 742, at(25, 9, 20)), s('sitting', 744, at(25, 9, 30)), s('sitting', 1000, at(25, 12)), s('sitting', 1000, at(25, 13)), s('sitting', 1000, at(25, 14))];
    assert.equal(favouriteHeights(samples, desk).sit.n, 3);
    assert.equal(favouriteHeights(samples, null).sit.n, 6);
  }],
]));

// ===== presence filter =====
// Runs observations through hmmStep and presenceDecision, from a person who has been active for 10 ticks.
function run(obs, { warm = 10 } = {}) {
  let belief = UNIFORM;
  let shown = null;
  let silent = 0;
  const out = [];
  for (const o of [...Array(warm).fill({ app: 'active' }), ...obs]) {
    belief = hmmStep(belief, o);
    silent = o.app ? 0 : silent + 1;
    const d = presenceDecision(belief, shown, silent);
    shown = d.shown;
    out.push(d);
  }
  return out.slice(warm);
}
const states = (outs) => outs.map((d) => d.state);

test("The presence model needs 3 lock ticks for away, ignores single blips, never calls idle away, and turns uncertain within 4 lost beats.", () => runCases([
  ['presence: the model rows add up to 1 and a missing observation only diffuses', () => {
    const b = hmmStep(UNIFORM, { app: 'locked', moved: true });
    assert.ok(Math.abs(b.reduce((s, x) => s + x, 0) - 1) < 1e-12);
    assert.deepEqual(hmmStep([0, 1, 0], {}).map((x) => Math.round(x * 100) / 100), [0.01, 0.95, 0.04]);
  }],
  ['presence: a lock needs at least 3 ticks to show away, and a longer lock does', () => {
    const s = states(run(Array(6).fill({ app: 'locked' })));
    assert.ok(!s.slice(0, 3).includes('away'), s.join());
    assert.equal(s[3], 'away');
    assert.equal(s[5], 'away');
  }],
  ['presence: a single lock blip or a single idle tick never shows away', () => {
    assert.ok(!states(run([{ app: 'locked' }, { app: 'active' }, { app: 'active' }])).includes('away'));
    assert.ok(!states(run([{ app: 'idle' }, { app: 'active' }])).includes('away'));
  }],
  ['presence: one spurious active while away never shows active, two locked ticks bring it back', () => {
    const s = states(run([...Array(6).fill({ app: 'locked' }), { app: 'active' }, { app: 'locked' }, { app: 'locked' }]));
    assert.equal(s[5], 'away');
    assert.ok(!s.slice(6).includes('active'), s.join());
    assert.equal(s.at(-1), 'away');
  }],
  ['presence: idle alone never shows away, it shows idle', () => {
    const s = states(run(Array(200).fill({ app: 'idle' })));
    assert.ok(!s.includes('away'));
    assert.equal(s.at(-1), 'idle');
  }],
  ['presence: a lost heartbeat is uncertain within 4 ticks and stays so', () => {
    const s = states(run(Array(20).fill({})));
    assert.equal(s[0], 'active');
    assert.equal(s[3], 'uncertain');
    assert.ok(s.slice(3).every((x) => x === 'uncertain'));
  }],
  ['presence: confidence is the posterior of the shown state, rounded to 2 digits', () => {
    const d = run([{ app: 'active' }])[0];
    assert.equal(d.state, 'active');
    assert.ok(d.confidence >= 0.95 && d.confidence <= 1);
    assert.equal(presenceDecision([0.5, 0.3, 0.2]).state, 'uncertain');
    assert.equal(presenceDecision([0.7, 0.2, 0.1], 1).state, 'uncertain'); // the shown state (active) fell under 0.6
    assert.equal(presenceDecision([0.7, 0.2, 0.1], 0).state, 'away'); // 0.7 is enough to keep a state, not to switch to it
  }],
  ['presence: desk movement alone makes away less likely', () => {
    const away = [0.98, 0.01, 0.01];
    assert.ok(hmmStep(away, { moved: true })[0] < hmmStep(away, {})[0]);
  }],
]));

