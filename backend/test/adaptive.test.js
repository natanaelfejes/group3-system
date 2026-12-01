// Tests for the pure adaptive reminder functions (services/adaptive.js). No database, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARMS, betaSample, chooseArm, bestArm, sitLimit } from '../src/services/adaptive.js';
import { dueReminder } from '../src/services/healthLogic.js';

// mulberry32: small seeded rng
const seeded = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

test('betaSample: sample mean is close to a / (a + b)', () => {
  for (const [a, b] of [[1, 1], [8, 3], [2, 12]]) {
    const rng = seeded(42);
    const n = 20_000;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const x = betaSample(a, b, rng);
      assert.ok(x > 0 && x < 1);
      sum += x;
    }
    assert.ok(Math.abs(sum / n - a / (a + b)) < 0.01, `Beta(${a},${b}) mean ${sum / n}`);
  }
});

test('chooseArm: with no data every arm gets picked, and the same seed gives the same choice', () => {
  const rng = seeded(7);
  const picks = new Set(Array.from({ length: 200 }, () => chooseArm({}, rng)));
  assert.deepEqual([...picks].sort(), ARMS);
  assert.equal(chooseArm({}, seeded(3)), chooseArm({}, seeded(3)));
});

test('chooseArm converges to the rewarded arm over a simulated run', () => {
  const rng = seeded(2026);
  const truth = { 30: 0.3, 40: 0.8, 50: 0.4, 60: 0.2 }; // chance the user stands within 10 min
  const stats = {};
  const pulls = { 30: 0, 40: 0, 50: 0, 60: 0 };
  for (let i = 0; i < 400; i++) {
    const arm = chooseArm(stats, rng);
    stats[arm] ??= { wins: 0, losses: 0 };
    stats[arm][rng() < truth[arm] ? 'wins' : 'losses']++;
    if (i >= 300) pulls[arm]++;
  }
  assert.ok(pulls[40] >= 80, `arm 40 was picked ${pulls[40]} of the last 100`);
  assert.equal(bestArm(stats), 40);
});

test('bestArm: null without results, highest posterior mean otherwise', () => {
  assert.equal(bestArm({}), null);
  assert.equal(bestArm({ 50: { wins: 3, losses: 0 }, 30: { wins: 1, losses: 3 } }), 50);
});

test('sitLimit precedence: routine > adaptive > personal > default', () => {
  const routine = { sit_minutes: 25, stand_minutes: 5 };
  assert.deepEqual(sitLimit({ routine, adaptiveArm: 40, personalMin: 35 }, 45), { minutes: null, source: 'routine' });
  assert.deepEqual(sitLimit({ adaptiveArm: 40, personalMin: 35 }, 45), { minutes: 40, source: 'adaptive' });
  assert.deepEqual(sitLimit({ personalMin: 35 }, 45), { minutes: 35, source: 'personal' });
  assert.deepEqual(sitLimit({}, 45), { minutes: 45, source: 'default' });
});

test('dueReminder reports which source set the sit limit', () => {
  const now = Date.now();
  const period = { position: 'sitting', since: now - 50 * 60_000 };
  assert.equal(dueReminder(period, null, now, { defaultSitMin: 40, sitSource: 'adaptive' }).source, 'adaptive');
  assert.equal(dueReminder(period, null, now, { defaultSitMin: 40 }).source, 'default');
  assert.equal(dueReminder(period, { sit_minutes: 30, stand_minutes: 5 }, now, { sitSource: 'adaptive' }).source, 'routine');
});
