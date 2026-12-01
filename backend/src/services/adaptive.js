// ===== Adaptive sit reminders (pure: no database, no timers) =====
// Thompson sampling over a few candidate sit limits. Reward = the user stood within 10 min of the reminder.
// Rules and numbers: docs/health-logic.md. rng is injectable (returns [0, 1)) so tests are repeatable.

export const ARMS = [30, 40, 50, 60]; // minutes
export const MIN_RESOLVED = 10; // resolved reminders before the limit adapts

const normal = (rng) => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng()); // Box-Muller

// Gamma(k, 1) for k >= 1 (Marsaglia-Tsang). Beta(1 + wins, 1 + losses) never needs k < 1.
function gamma(k, rng) {
  const d = k - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = normal(rng);
    const v = (1 + c * x) ** 3;
    if (v <= 0) continue;
    const u = rng();
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

export function betaSample(a, b, rng = Math.random) {
  const x = gamma(a, rng);
  return x / (x + gamma(b, rng));
}

// stats = { [armMin]: { wins, losses } }, missing arms count as no data (Beta(1,1) prior).
const counts = (stats, arm) => ({ w: stats?.[arm]?.wins ?? 0, l: stats?.[arm]?.losses ?? 0 });

// The arm (minutes) whose Beta sample is highest.
export function chooseArm(stats, rng = Math.random) {
  let best = null;
  let bestSample = -1;
  for (const arm of ARMS) {
    const { w, l } = counts(stats, arm);
    const s = betaSample(1 + w, 1 + l, rng);
    if (s > bestSample) [best, bestSample] = [arm, s];
  }
  return best;
}

// The arm with the highest posterior mean, for display. null when no arm has any result yet.
export function bestArm(stats) {
  let best = null;
  let bestMean = -1;
  for (const arm of ARMS) {
    const { w, l } = counts(stats, arm);
    if (w + l === 0) continue;
    const mean = (1 + w) / (2 + w + l);
    if (mean > bestMean) [best, bestMean] = [arm, mean];
  }
  return best;
}

// Which setting sets the sit limit. routine > adaptive (arm given only once enough results exist) > personal > default.
// minutes is null for a routine: dueReminder reads the routine's own limits.
export function sitLimit({ routine = null, adaptiveArm = null, personalMin = null }, defaultMin) {
  if (routine) return { minutes: null, source: 'routine' };
  if (adaptiveArm != null) return { minutes: adaptiveArm, source: 'adaptive' };
  if (personalMin != null) return { minutes: personalMin, source: 'personal' };
  return { minutes: defaultMin, source: 'default' };
}

// The result of one reminder, for the learning. stood = a standing row within 10 min. deskMs = time at the desk in
// those 10 min; tracked = at-desk data exists for that time. Standing is a win. Not standing is a loss only if the
// person stayed at the desk (up to 2 min away is fine); if they left, there was nobody to stand up, so it does not
// count (null, left out of the learning).
export function rewardOutcome({ stood, deskMs = 0, tracked = false, windowMs = 10 * 60_000 }) {
  if (stood) return true;
  return tracked && deskMs < windowMs - 2 * 60_000 ? null : false;
}
