// Tests for "at desk" (services/atDesk.js) and where it is used: the stats, the reward of the adaptive reminders,
// the favourite heights, the missing-table fallback. No database, no network, injectable clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deskStatus, deskLabel, mergeIntervals, makeDesk, countedMs, atDeskStretch, createAtDesk } from '../src/services/atDesk.js';
import { dailySummary, periods, favouriteHeights, buildStats } from '../src/services/insights.js';
import { rewardOutcome } from '../src/services/adaptive.js';
import { minutesBetween, DEFAULTS } from '../src/services/healthLogic.js';
import { getIntervals, getIntervalsMany, insertIntervals } from '../src/repositories/presenceIntervals.js';

const MIN = 60_000;
const at = (d, h, m = 0) => new Date(2026, 10, d, h, m).getTime();
const row = (position, t, height_mm = null) => ({ position, recorded_at: new Date(t).toISOString(), height_mm });
const iv = (a, b) => ({ a, b });

test('deskStatus: present when active, idle under 5 min and beating; away when locked, idle 5 min, or silent 2 min', () => {
  const rec = (state, stateSince, lastBeatAt) => ({ state, stateSince, lastBeatAt });
  assert.equal(deskStatus(rec('active', 0, 100 * MIN), 100 * MIN).present, true);
  assert.equal(deskStatus(rec('idle', 100 * MIN, 104 * MIN), 104 * MIN).present, true); // idle 4 min
  const idle5 = deskStatus(rec('idle', 100 * MIN, 105 * MIN), 105 * MIN);
  assert.deepEqual([idle5.present, idle5.awaySince], [false, 105 * MIN]); // idle 5 min: away from the 5 min mark
  assert.equal(deskStatus(rec('locked', 100 * MIN, 100 * MIN), 100 * MIN).present, false);
  const silent = deskStatus(rec('active', 0, 100 * MIN), 102 * MIN);
  assert.deepEqual([silent.present, silent.awaySince], [false, 100 * MIN]); // no beat for 2 min
  assert.equal(deskStatus(rec('active', 0, 100 * MIN), 102 * MIN - 1).present, true);
});

test('deskLabel: at desk, then away under 10 min, then on a break from 10 min', () => {
  const r = { state: 'locked', stateSince: 100 * MIN, lastBeatAt: 100 * MIN };
  assert.equal(deskLabel({ ...r, state: 'active' }, 100 * MIN, 10), 'at_desk');
  assert.equal(deskLabel(r, 109 * MIN, 10), 'away');
  assert.equal(deskLabel(r, 110 * MIN, 10), 'break');
});

test('countedMs: overlaps, nothing before the first interval is removed, and no data counts everything', () => {
  const desk = makeDesk([iv(100 * MIN, 130 * MIN), iv(160 * MIN, 200 * MIN)]);
  assert.equal(countedMs(110 * MIN, 190 * MIN, desk), 20 * MIN + 30 * MIN); // 110-130 and 160-190
  assert.equal(countedMs(0, 100 * MIN, desk), 100 * MIN); // before from: the old rule, all of it counts
  assert.equal(countedMs(130 * MIN, 160 * MIN, desk), 0); // the gap
  assert.equal(countedMs(0, 300 * MIN, desk), 100 * MIN + 30 * MIN + 40 * MIN);
  assert.equal(countedMs(10 * MIN, 40 * MIN, null), 30 * MIN);
});

test('mergeIntervals: a gap under 2 min is closed, 2 min or more stays', () => {
  assert.deepEqual(mergeIntervals([iv(0, 10 * MIN), iv(11 * MIN, 20 * MIN)]), [iv(0, 20 * MIN)]);
  assert.equal(mergeIntervals([iv(0, 10 * MIN), iv(12 * MIN, 20 * MIN)]).length, 2);
});

test('atDeskStretch: a short absence pauses the clock, a break resets it, a break right now is 0', () => {
  const brk = 10 * MIN;
  const list = [iv(0, 20 * MIN), iv(25 * MIN, 40 * MIN)]; // 5 min away in between
  assert.deepEqual(atDeskStretch(list, 0, 40 * MIN, brk), { atDeskMs: 35 * MIN, breakEndedAt: null });
  const lunch = [iv(0, 20 * MIN), iv(60 * MIN, 70 * MIN)]; // 40 min away
  assert.deepEqual(atDeskStretch(lunch, 0, 70 * MIN, brk), { atDeskMs: 10 * MIN, breakEndedAt: 60 * MIN });
  assert.deepEqual(atDeskStretch(list, 0, 55 * MIN, brk), { atDeskMs: 0, breakEndedAt: null }); // away since 40, now 55
  assert.equal(atDeskStretch(list, 10 * MIN, 41 * MIN, brk).atDeskMs, 10 * MIN + 15 * MIN); // clipped to since
});

// A fake clock and a client that sends a heartbeat every 30 s, like the web app.
function tracker() {
  let t = 1000 * MIN;
  const d = createAtDesk(() => t);
  const beats = (min, state = 'active') => {
    for (let i = 0; i < min * 2; i++) {
      d.beat('u', state);
      t += 30_000;
    }
  };
  const wait = (min) => { // silence: time passes, the server tick runs every 30 s
    for (let i = 0; i < min * 2; i++) {
      t += 30_000;
      d.tick();
    }
  };
  return { d, beats, wait };
}

test('tracker: heartbeats open an interval, silence closes it where it ended, a lock of about a minute does not split it', () => {
  const { d, beats, wait } = tracker();
  beats(1);
  assert.equal(d.label('u', 10), 'at_desk');
  wait(5);
  assert.equal(d.label('u', 10), 'away');
  wait(6);
  assert.equal(d.label('u', 10), 'break');
  const closed = d.takeQueue();
  assert.equal(closed.length, 1);
  assert.equal(closed[0].b - closed[0].a, 30_000); // 2 beats, the interval ends at the last one, not when the tick noticed
  beats(5); // back after the break
  d.beat('u', 'locked'); // locked for 1 min (the interval ends at the last beat before it, so up to 30 s more is counted as away)
  wait(1);
  beats(5);
  d.remove('u'); // sharing switched off closes it
  const second = d.takeQueue();
  assert.equal(second.length, 1);
  assert.ok(Math.abs(second[0].b - second[0].a - 11 * MIN) <= MIN, `one merged interval, got ${(second[0].b - second[0].a) / MIN} min`);
  assert.equal(d.label('u', 10), null);
});

test('tracker: a lock of 2 min or more splits the interval, idle 5 min is away, and forget drops what is queued', () => {
  const { d, beats, wait } = tracker();
  beats(3);
  d.beat('u', 'locked');
  wait(3);
  beats(3);
  assert.equal(d.takeQueue().length, 1); // the first stretch, closed when the lock passed the merge gap
  const idle = tracker();
  idle.beats(1);
  idle.beats(7, 'idle');
  assert.equal(idle.d.label('u', 10), 'away');
  const mem = idle.d.memory('u');
  assert.ok(Math.abs(mem.at(-1).b - mem.at(-1).a - 6 * MIN) <= 30_000); // 1 min active + 5 min idle
  idle.d.remove('u');
  idle.d.forget('u');
  assert.deepEqual(idle.d.takeQueue(), []);
});

test('stats: a lunch break is not counted, nor is time after the last interval; without data everything counts', () => {
  const rows = [row('sitting', at(25, 9)), row('standing', at(25, 14))];
  const desk = makeDesk([iv(at(25, 9), at(25, 11)), iv(at(25, 13), at(25, 14, 30))]);
  const NOW = at(26, 8);
  const d = dailySummary(rows, at(25, 0), NOW, desk);
  assert.deepEqual([d.sittingMin, d.standingMin], [180, 30]); // sitting 9-14 at the desk 9-11 and 13-14 (no cap, the desk covers it); standing 14-14:30
  assert.equal(dailySummary(rows, at(25, 0), NOW, null).sittingMin, 180); // old rule: the 180 cap only
  const sit = periods(rows, at(25, 0), at(26, 0), NOW, 180, desk)[0];
  assert.equal(sit.ms / MIN, 180);
  // the desk starts at 13:00, after the period began: not covered, so the cap still stops the period at 12:00 (raw, 180)
  assert.equal(periods(rows, at(25, 0), at(26, 0), NOW, 180, makeDesk([iv(at(25, 13), at(25, 14))]))[0].ms / MIN, 180);
  assert.deepEqual(minutesBetween(rows, at(25, 0), at(25, 15), null, desk), { sittingMinutes: 180, standingMinutes: 30 }); // today's total: no cap, lunch out
  assert.equal(buildStats(rows, NOW, 7, desk).days.at(-2).sittingMin, 180); // the stats use the desk too
});

test('day over midnight: an interval over midnight counts on both days', () => {
  const rows = [row('sitting', at(25, 22))];
  const desk = makeDesk([iv(at(25, 22), at(26, 1))]);
  const NOW = at(26, 8);
  assert.equal(dailySummary(rows, at(25, 0), NOW, desk).sittingMin, 120);
  assert.equal(dailySummary(rows, at(26, 0), NOW, desk).sittingMin, 60);
});

test('favourite heights: heights set while away are not learned', () => {
  const s = (position, mm, t) => ({ position, height_mm: mm, recorded_at: new Date(t).toISOString() });
  const desk = makeDesk([iv(at(25, 9), at(25, 10))]);
  const samples = [s('sitting', 740, at(25, 9, 10)), s('sitting', 742, at(25, 9, 20)), s('sitting', 744, at(25, 9, 30)), s('sitting', 1000, at(25, 12)), s('sitting', 1000, at(25, 13)), s('sitting', 1000, at(25, 14))];
  assert.equal(favouriteHeights(samples, desk).sit.n, 3);
  assert.equal(favouriteHeights(samples, null).sit.n, 6);
});

test('adaptive reward: standing wins; not standing while away is left out; not standing at the desk loses', () => {
  const w = 10 * MIN;
  assert.equal(rewardOutcome({ stood: true, deskMs: 0, tracked: true }), true);
  assert.equal(rewardOutcome({ stood: false, deskMs: w, tracked: true }), false); // stayed and did not stand
  assert.equal(rewardOutcome({ stood: false, deskMs: 3 * MIN, tracked: true }), null); // left: nobody to stand up
  assert.equal(rewardOutcome({ stood: false, deskMs: 0, tracked: false }), false); // no at-desk data: the old rule
  assert.equal(rewardOutcome({ stood: false, deskMs: w - 2 * MIN, tracked: true }), false); // up to 2 min away is fine
});

test('defaults: break is 10 min, sit and stand limits 45', () => {
  assert.equal(DEFAULTS.breakMin, 10);
  assert.equal(DEFAULTS.defaultStandMin, 45);
});

test('missing table: reads return null and writes return null, with one warning only', async () => {
  const warns = [];
  const warn = console.warn;
  console.warn = (m) => warns.push(m);
  try {
    const db = { query: async () => Promise.reject(Object.assign(new Error('relation does not exist'), { code: '42P01' })) };
    assert.equal(await getIntervals('u', 0, 1, db), null);
    assert.equal(await insertIntervals([{ userId: 'u', a: 0, b: 1 }], db), null);
    assert.equal(await insertIntervals([], db), 0);
    assert.equal(warns.length, 1);
    await assert.rejects(getIntervals('u', 0, 1, { query: async () => Promise.reject(Object.assign(new Error('boom'), { code: '08006' })) }), /boom/);
  } finally {
    console.warn = warn;
  }
});

test('idle: the person is away exactly 5 min after the last input, not 5 min after the detector fired', () => {
  let t = 0;
  const d = createAtDesk(() => t);
  d.beat('u', 'active'); // last input at 0
  t = 90_000; // the browser notices 1 min of idle, and the next beat is 30 s later; it says the idle began 90 s ago
  for (; t <= 8 * MIN; t += 30_000) d.beat('u', 'idle', t);
  const [{ a, b }] = d.memory('u').length ? d.memory('u') : d.takeQueue();
  assert.equal(b - a, 5 * MIN);
});

test('checkpoints: the open interval is written up to now at every flush, and stays the same row when it closes', () => {
  let t = 0;
  const d = createAtDesk(() => t);
  for (; t < 2 * MIN; t += 30_000) d.beat('u');
  assert.deepEqual(d.checkpoints(), [{ userId: 'u', a: 0, b: t }]);
  d.remove('u');
  assert.equal(d.checkpoints().length, 0);
  assert.equal(d.takeQueue()[0].a, 0); // same start as the checkpoint, so the closing write updates it
});

test('desk from the earliest interval ever: time before it counts raw, time after it only at the desk', () => {
  const list = [iv(at(25, 14), at(25, 15))]; // today only
  const yesterday = at(24, 10);
  const desk = makeDesk(list, yesterday); // the person was tracked since yesterday
  assert.equal(countedMs(at(25, 9), at(25, 15), desk) / MIN, 60); // away until 14:00 is not counted
  assert.equal(countedMs(at(25, 9), at(25, 15), makeDesk(list)) / MIN, 360); // the first interval as the start: 5 h raw
  assert.equal(makeDesk([], null), null);
  assert.equal(countedMs(at(25, 9), at(25, 10), makeDesk([], yesterday)), 0); // tracked, but no interval
});

test('getIntervalsMany: one query for all users', async () => {
  let calls = 0;
  const db = { query: async () => (calls++, { rows: [
    { user_id: 'x', started_at: new Date(1000), ended_at: new Date(2000) },
    { user_id: 'y', started_at: new Date(3000), ended_at: new Date(4000) },
    { user_id: 'x', started_at: new Date(5000), ended_at: new Date(6000) } ] }) };
  const m = await getIntervalsMany(['x', 'y', 'z'], 0, 9000, db);
  assert.equal(calls, 1);
  assert.deepEqual([m.get('x').length, m.get('y').length, m.get('z')], [2, 1, undefined]);
});
