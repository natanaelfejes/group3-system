// Tests for the presence status rule (healthLogic.js presenceStatus) and the in-memory heartbeat store.
// No database, no network, fake times. The routes are tested in health.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presenceStatus, configFromEnv } from '../src/services/healthLogic.js';
import { createPresence } from '../src/services/presence.js';

const MIN = 60_000;
const NOW = Date.UTC(2026, 10, 30, 9, 0, 0);
// appAgoMin / movedAgoMin: minutes since the last app input / desk move, or null for "never"
const status = (appAgoMin, movedAgoMin) =>
  presenceStatus(
    { appAt: appAgoMin === null ? null : NOW - appAgoMin * MIN, movedAt: movedAgoMin === null ? null : NOW - movedAgoMin * MIN },
    NOW,
  );

test('presence: active by app input within 5 minutes', () => {
  assert.deepEqual(status(2, null), { status: 'active', source: 'app', minutesAgo: 2 });
  assert.deepEqual(status(2, 40), { status: 'active', source: 'app', minutesAgo: 2 }); // old desk movement does not matter
});

test('presence: active by desk movement within 5 minutes, but only for someone with a fresh app heartbeat', () => {
  assert.deepEqual(status(20, 3), { status: 'active', source: 'desk', minutesAgo: 3 });
});

test('presence: idle once both are 5 minutes or older, minutesAgo is the newer of the two', () => {
  assert.deepEqual(status(5, null), { status: 'idle', source: 'app', minutesAgo: 5 }); // exactly 5 is idle
  assert.deepEqual(status(12, 8), { status: 'idle', source: 'desk', minutesAgo: 8 });
  assert.equal(status(4.9, null).status, 'active');
});

test('presence: unknown with no app heartbeat or an old one, even when the desk moved', () => {
  const unknown = { status: 'unknown', source: null, minutesAgo: null };
  assert.deepEqual(status(null, null), unknown);
  assert.deepEqual(status(31, null), unknown);
  assert.deepEqual(status(null, 1), unknown); // desk movement alone does not show a person
  assert.deepEqual(status(31, 1), unknown); // an old heartbeat is not rescued by the desk
  assert.equal(status(30, null).status, 'idle'); // exactly 30 minutes is still known
});

test('presence: the active window comes from the config and HEALTH_ACTIVE_WINDOW_MIN', () => {
  const at = { appAt: NOW - 8 * MIN };
  assert.equal(presenceStatus(at, NOW, { activeWindowMin: 10 }).status, 'active');
  assert.equal(presenceStatus(at, NOW, { activeWindowMin: 5 }).status, 'idle');
  assert.equal(configFromEnv({ HEALTH_ACTIVE_WINDOW_MIN: '2' }).activeWindowMin, 2);
  assert.equal(configFromEnv({}).activeWindowMin, 5);
});

test('presence memory: keeps the newest time per user and caps how many users it holds', () => {
  let t = 1000;
  const p = createPresence(() => t);
  p.beat('a');
  t = 2000;
  p.beat('a');
  assert.deepEqual(p.all(), [['a', 2000]]);
  p.remove('a');
  p.remove('never-seen'); // harmless
  assert.deepEqual(p.all(), []);
  for (let i = 0; i < 5100; i++) p.beat(`u${i}`);
  assert.equal(p.all().length, 5000);
  assert.ok(!p.all().some(([id]) => id === 'a')); // the oldest were dropped
});

test('presence memory: only an active beat refreshes the last-input time, idle and locked beats do not', () => {
  let t = 1000;
  const p = createPresence(() => t);
  p.beat('a', 'active');
  t = 2000;
  p.beat('a', 'idle');
  t = 3000;
  p.beat('a', 'locked');
  assert.deepEqual(p.all(), [['a', 1000]]);
  t = 4000;
  p.beat('a', 'active');
  assert.deepEqual(p.all(), [['a', 4000]]);
  t = 5000;
  p.beat('b', 'idle'); // first beat ever: the person just switched sharing on
  assert.deepEqual(p.all().find(([id]) => id === 'b'), ['b', 5000]);
});
