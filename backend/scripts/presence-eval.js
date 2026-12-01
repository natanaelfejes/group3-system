// Runs the presence filter on synthetic labelled sessions and prints the confusion matrix.
// Usage (in backend/): node scripts/presence-eval.js [--seed 1] [--sessions 300]
// The generator is not the model: it draws a true state timeline with its own dwell times and noise (lock blips, spurious
// input, dropped heartbeats, desk moves), so the filter is not scored on data made from its own numbers.
// The numbers are only as good as these assumptions. They are not measured on people.
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { rng } from './seed-demo.js';
import { hmmStep, presenceDecision, UNIFORM } from '../src/services/insights.js';

export const TRUE_STATES = ['away', 'active', 'idle'];
const SHOWN = ['away', 'active', 'idle', 'uncertain'];

// Ticks of 30 s. Mean length in ticks of each true state, and what the app reports per tick: [active, idle, locked, no heartbeat]
const DWELL = { away: 24, active: 50, idle: 8 };
const APP = {
  away: [0.03, 0.2, 0.7, 0.07], // mostly locked, sometimes left unlocked, a bump of the mouse, a frozen tab
  active: [0.85, 0.09, 0.01, 0.05], // reading is idle, a lock blip is rare
  idle: [0.05, 0.85, 0.01, 0.09],
};
const MOVED = { away: 0.002, active: 0.03, idle: 0.01 };

// One session: true states and observations per tick, from a seeded generator.
export function simulate(random, ticks = 120) {
  const truth = [];
  const obs = [];
  let state = TRUE_STATES[Math.floor(random() * 3)];
  while (truth.length < ticks) {
    const len = Math.max(2, Math.round(-DWELL[state] * Math.log(1 - random())));
    for (let i = 0; i < len && truth.length < ticks; i++) {
      truth.push(state);
      let r = random();
      const k = APP[state].findIndex((p) => (r -= p) < 0);
      obs.push({ app: ['active', 'idle', 'locked', undefined][k === -1 ? 3 : k], moved: random() < MOVED[state] });
    }
    const others = TRUE_STATES.filter((s) => s !== state);
    state = others[Math.floor(random() * 2)];
  }
  return { truth, obs };
}

// Confusion matrix { truth: { shown: count } } over many sessions. Each session starts with the filter in the dark.
export function evaluate(seed = 1, sessions = 300) {
  const random = rng(seed);
  const matrix = Object.fromEntries(TRUE_STATES.map((t) => [t, Object.fromEntries(SHOWN.map((s) => [s, 0]))]));
  for (let n = 0; n < sessions; n++) {
    const { truth, obs } = simulate(random);
    let belief = UNIFORM;
    let shown = null;
    let silent = 0;
    obs.forEach((o, i) => {
      belief = hmmStep(belief, o);
      silent = o.app ? 0 : silent + 1;
      const d = presenceDecision(belief, shown, silent);
      shown = d.shown;
      if (i >= 4) matrix[truth[i]][d.state]++; // the first 2 minutes are the start-up of the filter
    });
  }
  const cells = Object.values(matrix).flatMap((row) => Object.entries(row));
  const total = cells.reduce((s, [, n]) => s + n, 0);
  const uncertain = cells.filter(([k]) => k === 'uncertain').reduce((s, [, n]) => s + n, 0);
  const correct = TRUE_STATES.reduce((s, t) => s + matrix[t][t], 0);
  return { matrix, total, uncertain, accuracyShown: correct / (total - uncertain), coverage: 1 - uncertain / total };
}

function main() {
  const { values } = parseArgs({ options: { seed: { type: 'string', default: '1' }, sessions: { type: 'string', default: '300' } } });
  const r = evaluate(Number(values.seed), Number(values.sessions));
  console.log(`seed ${values.seed}, ${values.sessions} sessions of 60 min, ${r.total} ticks scored (rows: truth, columns: shown)`);
  console.log(['truth'.padEnd(8), ...SHOWN.map((s) => s.padStart(10))].join(''));
  for (const t of TRUE_STATES) console.log([t.padEnd(8), ...SHOWN.map((s) => String(r.matrix[t][s]).padStart(10))].join(''));
  console.log(`accuracy on shown (not uncertain) ticks: ${(r.accuracyShown * 100).toFixed(1)}%`);
  console.log(`shown (not uncertain): ${(r.coverage * 100).toFixed(1)}% of ticks`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
