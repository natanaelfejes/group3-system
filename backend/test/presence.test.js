// Tests for the presence status rule (healthLogic.js presenceStatus) and the in-memory heartbeat store.
// No database, no network, fake times. The routes are tested in health.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presenceStatus } from '../src/services/healthLogic.js';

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

test('presence: unknown with no app heartbeat or an old one, even when the desk moved', () => {
  const unknown = { status: 'unknown', source: null, minutesAgo: null };
  assert.deepEqual(status(null, null), unknown);
  assert.deepEqual(status(31, null), unknown);
  assert.deepEqual(status(null, 1), unknown); // desk movement alone does not show a person
  assert.deepEqual(status(31, 1), unknown); // an old heartbeat is not rescued by the desk
  assert.equal(status(30, null).status, 'idle'); // exactly 30 minutes is still known
});
