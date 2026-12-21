// Tests for src/services/healthLogic.js and healthMonitor.js. No database, no network, fake clock.
// Run with: npm test (in backend/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTracker, dueReminder, configFromEnv, DEFAULTS } from '../src/services/healthLogic.js';

const POLL_S = 10; // the default poll interval
const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 30, 8, 0, 0);

// Feeds heights to a tracker, one per poll, on a fake clock. Returns the confirmed changes.
function run(heights, seed = null) {
  let t = T0;
  const tracker = createTracker({ now: () => t }, seed);
  const changes = [];
  for (const h of heights) {
    const change = tracker.observe(h);
    if (change) changes.push({ ...change, at: t });
    t += POLL_S * 1000;
  }
  return { changes, tracker, end: t };
}
const hold = (mm, seconds) => Array(seconds / POLL_S).fill(mm);

test('sitting is confirmed after the settle time, period starts at arrival', () => {
  const { changes } = run(hold(720, 300));
  assert.equal(changes.length, 1);
  assert.deepEqual([changes[0].position, changes[0].since, changes[0].at], ['sitting', T0, T0 + DEFAULTS.settleMs]);
});

test('a real change to standing counts once the desk has stopped for the settle time', () => {
  // 10 min sitting, travel up (about 20 s), then stay
  const { changes } = run([...hold(720, 600), 1040, 1100, ...hold(1100, 300)]);
  assert.deepEqual(changes.map((c) => c.position), ['sitting', 'standing']);
  const arrival = T0 + 600_000 + 10_000; // first poll at 1100 (the desk stopped)
  assert.equal(changes[1].since, arrival);
  assert.equal(changes[1].at, arrival + DEFAULTS.settleMs);
});

test('noise: a short bump up is ignored', () => {
  const { changes } = run([...hold(720, 300), ...hold(1100, 60), ...hold(720, 300)]);
  assert.deepEqual(changes.map((c) => c.position), ['sitting']);
});

test('reminder: default is 45 min sitting and 45 min standing', () => {
  const sitting = { position: 'sitting', since: T0 };
  assert.equal(dueReminder(sitting, null, T0 + 44 * MIN), null);
  assert.deepEqual(dueReminder(sitting, null, T0 + 45 * MIN), {
    action: 'stand',
    limitMinutes: 45,
    minutesInPosition: 45,
    source: 'default',
  });
  const stand = { position: 'standing', since: T0 };
  assert.equal(dueReminder(stand, null, T0 + 44 * MIN), null);
  assert.deepEqual(dueReminder(stand, null, T0 + 45 * MIN), { action: 'sit', limitMinutes: 45, minutesInPosition: 45, source: 'default' });
  // sitSource names the sit limit only
  assert.equal(dueReminder(stand, null, T0 + 45 * MIN, { sitSource: 'adaptive' }).source, 'default');
  assert.equal(dueReminder(stand, null, T0 + 20 * MIN, { defaultStandMin: 20 }).limitMinutes, 20);
  assert.equal(configFromEnv({ HEALTH_DEFAULT_STAND_MIN: '30' }).defaultStandMin, 30);
  assert.equal(dueReminder({ position: null, since: null }, null, T0), null);
});

test('reminder: the active routine sets both limits', () => {
  const routine = { sit_minutes: 30, stand_minutes: 10 };
  assert.equal(dueReminder({ position: 'sitting', since: T0 }, routine, T0 + 29 * MIN), null);
  assert.equal(dueReminder({ position: 'sitting', since: T0 }, routine, T0 + 30 * MIN).source, 'routine');
  const stand = dueReminder({ position: 'standing', since: T0 }, routine, T0 + 11 * MIN);
  assert.deepEqual([stand.action, stand.limitMinutes, stand.minutesInPosition], ['sit', 10, 11]);
});
