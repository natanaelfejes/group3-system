// Tests for "at desk" (services/atDesk.js), the live presence record, and the 180 min cap on today's minutes.
// No database, no network, injectable clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deskStatus, deskLabel, createAtDesk } from '../src/services/atDesk.js';
import { dailySummary } from '../src/services/insights.js';
import { minutesBetween, DEFAULTS } from '../src/services/healthLogic.js';

const MIN = 60_000;
const at = (d, h, m = 0) => new Date(2026, 10, d, h, m).getTime();
const row = (position, t, height_mm = null) => ({ position, recorded_at: new Date(t).toISOString(), height_mm });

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

// A fake clock and a client that sends a heartbeat every 30 s, like the web app.
function tracker() {
  let t = 1000 * MIN;
  const d = createAtDesk(() => t, 10);
  // what the admin list shows, null once the user is gone
  d.label = () => { const rec = new Map(d.all()).get('u'); return rec ? deskLabel(rec, t, 10) : null; };
  const beats = (min, state = 'active') => {
    for (let i = 0; i < min * 2; i++) {
      d.beat('u', state);
      t += 30_000;
    }
  };
  const wait = (min) => (t += min * MIN); // silence
  const rec = () => new Map(d.all()).get('u');
  return { d, beats, wait, rec, now: () => t };
}

test('tracker: at desk, away, on a break; breakEndedAt is set when the person is back from a break, not after a short absence', () => {
  const { d, beats, wait, rec, now } = tracker();
  beats(1);
  assert.equal(d.label(), 'at_desk');
  wait(5);
  assert.equal(d.label(), 'away');
  beats(1); // back after about 5 min: not a break
  assert.equal(rec().breakEndedAt, null);
  wait(11);
  assert.equal(d.label(), 'break');
  const back = now();
  beats(1);
  assert.equal(rec().breakEndedAt, back);
  d.beat('u', 'locked'); // locked for 12 min, then active again: also a break
  wait(12);
  const back2 = now();
  beats(1);
  assert.equal(rec().breakEndedAt, back2);
  d.forget('u'); // sharing switched off
  assert.equal(d.label(), null);
});

test('tracker: idle beats are away after 5 min and a break after 10, but the person is only back with input', () => {
  const { d, beats, rec, now } = tracker();
  beats(1);
  beats(7, 'idle');
  assert.equal(d.label(), 'away');
  beats(10, 'idle');
  assert.equal(d.label(), 'break');
  assert.equal(rec().breakEndedAt, null);
  const back = now();
  beats(1);
  assert.equal(rec().breakEndedAt, back);
  d.forget('u');
  assert.equal(d.label(), null);
});

test('idle: the person is away exactly 5 min after the last input, not 5 min after the detector fired', () => {
  let t = 0;
  const d = createAtDesk(() => t);
  d.beat('u', 'active'); // last input at 0
  t = 90_000; // the browser notices 1 min of idle, and the next beat is 30 s later; it says the idle began 90 s ago
  d.beat('u', 'idle', t);
  const rec = { ...new Map(d.all()).get('u'), lastBeatAt: 5 * MIN }; // still beating
  assert.equal(deskStatus(rec, 5 * MIN - 1).present, true);
  assert.deepEqual(deskStatus(rec, 5 * MIN), { present: false, awaySince: 5 * MIN });
  t = 0;
  d.beat('first', 'idle', 2 * MIN); // the first beat ever is idle: its idleMs counts too
  assert.equal(new Map(d.all()).get('first').stateSince, -2 * MIN);
});

test('today: each period counts at most 180 min, as in the stats', () => {
  const rows = [row('sitting', at(25, 8)), row('standing', at(25, 14))];
  assert.deepEqual(minutesBetween(rows, at(25, 0), at(25, 15)), { sittingMinutes: 180, standingMinutes: 60 });
  assert.equal(dailySummary(rows, at(25, 0), at(26, 8)).sittingMin, 180);
});

test('defaults: break is 10 min, sit and stand limits 45', () => {
  assert.equal(DEFAULTS.breakMin, 10);
  assert.equal(DEFAULTS.defaultStandMin, 45);
});

test('tracker: only an active beat moves lastActiveAt, idle and locked beats do not', () => {
  let t = 1000;
  const d = createAtDesk(() => t);
  d.beat('a', 'idle'); // first beat ever counts: the person just switched sharing on
  t = 2000;
  d.beat('a', 'locked');
  assert.equal(new Map(d.all()).get('a').lastActiveAt, 1000);
  t = 3000;
  d.beat('a', 'active');
  assert.equal(new Map(d.all()).get('a').lastActiveAt, 3000);
});
