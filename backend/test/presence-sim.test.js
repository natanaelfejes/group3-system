// The presence filter on synthetic labelled sessions (scripts/presence-eval.js). The sessions are drawn from the
// script's own model of people and noise, so these numbers say the filter copes with that noise, not with real people.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, simulate } from '../scripts/presence-eval.js';
import { rng } from '../scripts/seed-demo.js';
import { hmmStep, presenceDecision, UNIFORM } from '../src/services/insights.js';
import { runCases } from './cases.js';

test("Over simulated days the model is at least 90% accurate with 80% coverage, and 4 silent ticks are always uncertain.", () => runCases([
  ['presence sim: accuracy on shown ticks is at least 90% for three seeds, and most ticks are shown', () => {
    for (const seed of [1, 2, 3]) {
      const r = evaluate(seed, 300);
      assert.ok(r.accuracyShown >= 0.9, `seed ${seed}: accuracy ${r.accuracyShown}`);
      assert.ok(r.coverage >= 0.8, `seed ${seed}: shown ${r.coverage}`);
    }
  }],
  ['presence sim: no heartbeat for 4 ticks is always uncertain, on every tick of 300 sessions', () => {
    const random = rng(7);
    let checked = 0;
    for (let n = 0; n < 300; n++) {
      let belief = UNIFORM;
      let shown = null;
      let silent = 0;
      for (const o of simulate(random).obs) {
        belief = hmmStep(belief, o);
        silent = o.app ? 0 : silent + 1;
        const d = presenceDecision(belief, shown, silent);
        shown = d.shown;
        if (silent >= 4) {
          assert.equal(d.state, 'uncertain');
          checked++;
        }
      }
    }
    assert.ok(checked > 0, 'the sessions had no 4-tick gaps, the check did nothing');
  }],
]));

