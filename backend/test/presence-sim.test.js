// The presence filter on synthetic labelled sessions (scripts/presence-eval.js). The sessions are drawn from the
// script's own model of people and noise, so these numbers say the filter copes with that noise, not with real people.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, simulate } from '../scripts/presence-eval.js';
import { rng } from '../scripts/seed-demo.js';
import { hmmStep, presenceDecision, UNIFORM } from '../src/services/insights.js';

test('presence sim: accuracy on shown ticks is at least 90% for three seeds, and most ticks are shown', () => {
  for (const seed of [1, 2, 3]) {
    const r = evaluate(seed, 300);
    assert.ok(r.accuracyShown >= 0.9, `seed ${seed}: accuracy ${r.accuracyShown}`);
    assert.ok(r.coverage >= 0.8, `seed ${seed}: shown ${r.coverage}`);
  }
});

test('presence sim: no heartbeat for 4 ticks is always uncertain, on every tick of 300 sessions', () => {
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
});

test('presence sim: an absence of 20 ticks with a lock shows away, and a person who is only idle never does', () => {
  const run = (obs) => {
    let belief = UNIFORM;
    let shown = null;
    return obs.map((o) => {
      belief = hmmStep(belief, o);
      const d = presenceDecision(belief, shown);
      shown = d.shown;
      return d.state;
    });
  };
  const away = run([...Array(10).fill({ app: 'active' }), ...Array(20).fill({ app: 'locked' })]);
  assert.equal(away.at(-1), 'away');
  const idle = run([...Array(10).fill({ app: 'active' }), ...Array(120).fill({ app: 'idle', moved: false })]);
  assert.ok(!idle.includes('away'));
});
