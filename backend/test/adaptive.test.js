// Tests for the pure adaptive reminder functions (services/adaptive.js). No database, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARMS, betaSample, chooseArm, bestArm, rewardOutcome } from '../src/services/adaptive.js';
import { runCases } from './cases.js';

const MIN = 60_000;

// mulberry32: small seeded rng
const seeded = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

test("The bandit samples around a/(a+b), tries every arm first, converges on the rewarded arm, and rewards only standing within the window.", () => runCases([
  ['betaSample: sample mean is close to a / (a + b)', () => {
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
  }],
  ['chooseArm: with no data every arm gets picked, and the same seed gives the same choice', () => {
    const rng = seeded(7);
    const picks = new Set(Array.from({ length: 200 }, () => chooseArm({}, rng)));
    assert.deepEqual([...picks].sort(), ARMS);
    assert.equal(chooseArm({}, seeded(3)), chooseArm({}, seeded(3)));
  }],
  ['chooseArm converges to the rewarded arm over a simulated run', () => {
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
  }],
  ['bestArm: null without results, highest posterior mean otherwise', () => {
    assert.equal(bestArm({}), null);
    assert.equal(bestArm({ 50: { wins: 3, losses: 0 }, 30: { wins: 1, losses: 3 } }), 50);
  }],
  ['adaptive reward: standing wins; not standing while away is left out; not standing at the desk loses', () => {
    const w = 10 * MIN;
    assert.equal(rewardOutcome({ stood: true, deskMs: 0, tracked: true }), true);
    assert.equal(rewardOutcome({ stood: false, deskMs: w, tracked: true }), false); // stayed and did not stand
    assert.equal(rewardOutcome({ stood: false, deskMs: 3 * MIN, tracked: true }), null); // left: nobody to stand up
    assert.equal(rewardOutcome({ stood: false, deskMs: 0, tracked: false }), false); // no at-desk data: the old rule
    assert.equal(rewardOutcome({ stood: false, deskMs: w - 2 * MIN, tracked: true }), false); // up to 2 min away is fine
  }],
]));

