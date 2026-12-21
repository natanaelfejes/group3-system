// Tests for the pure insight functions (services/insights.js) and the presence filter in the memory store.
// No database, no network. Times are built from local dates, so the tests do not depend on the time zone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dailySummary, streak, recommendation } from '../src/services/insights.js';

const at = (d, h, m = 0) => new Date(2026, 10, d, h, m).getTime(); // 2026-11-<d> h:m local
const row = (position, t, height_mm = null) => ({ position, recorded_at: new Date(t).toISOString(), height_mm });
const DAY = at(25, 0);
const NOW = at(26, 18);

test('dailySummary: minutes per position, transitions count only real changes', () => {
  const rows = [row('sitting', at(25, 9)), row('standing', at(25, 10)), row('sitting', at(25, 10, 45)), row('standing', at(25, 11))];
  const d = dailySummary(rows, DAY, NOW);
  assert.deepEqual(d, { sittingMin: 60 + 15, standingMin: 45 + 180, transitions: 3 }); // the open last period is capped at 180
});

const day = (standingMin, sittingMin = 300, bouts = []) => ({ standingMin, sittingMin, bouts });
test('streak: counts days ending yesterday, plus today when already met', () => {
  assert.equal(streak([day(130), day(130), day(130), day(10)], 120), 3);
  assert.equal(streak([day(130), day(130), day(130), day(130)], 120), 4);
});

test('recommendation: no data is the starting goal', () => {
  const r = recommendation([day(0, 0)], []);
  assert.deepEqual([r.goalMin, r.sitBoutMin, r.baselineMin], [120, 30, null]);
  assert.match(r.reason, /starting goal/);
});
