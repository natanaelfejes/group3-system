// ===== "Active in the app" memory =====
// The browser sends a heartbeat when the user used their own HeightHub tab (mouse, keys, scroll). We keep one
// timestamp per user, in memory only: nothing is written to the database and nothing but the time is kept.
// The status rule is presenceStatus() in healthLogic.js. The state and confidence come from an HMM filter that runs
// once per tick (insights.js). See docs/health-logic.md.
import { hmmStep, presenceDecision, UNIFORM } from './insights.js';

const MAX_USERS = 5000; // the endpoint has no auth yet: bounds memory if someone posts made-up ids

export function createPresence(now = Date.now) {
  const lastAppAt = new Map(); // userId -> ms
  const model = new Map(); // userId -> { app (state since the last tick, or null), belief, shown, silent, view }
  return {
    beat(userId, state = 'active') {
      lastAppAt.delete(userId); // re-insert at the end, so the oldest entry is the first one
      lastAppAt.set(userId, now());
      const m = model.get(userId) ?? { belief: UNIFORM, shown: null, silent: 0, view: null };
      model.set(userId, { ...m, app: state });
      if (lastAppAt.size > MAX_USERS) {
        const oldest = lastAppAt.keys().next().value;
        lastAppAt.delete(oldest);
        model.delete(oldest);
      }
    },
    remove(userId) { // the user switched sharing off
      model.delete(userId);
      return lastAppAt.delete(userId);
    },
    // [[userId, ms], ...]
    all: () => [...lastAppAt],
    // One filter step per user. movedSince(userId) -> true if the desk moved since the last tick.
    tick(movedSince) {
      for (const [userId, m] of model) {
        m.belief = hmmStep(m.belief, { app: m.app ?? undefined, moved: movedSince(userId) });
        m.silent = m.app ? 0 : m.silent + 1;
        m.app = null;
        const d = presenceDecision(m.belief, m.shown, m.silent);
        m.shown = d.shown;
        m.view = { state: d.state, confidence: d.confidence };
      }
    },
    // { state, confidence } from the last tick, or "uncertain" before the first one
    view: (userId) => model.get(userId)?.view ?? { state: 'uncertain', confidence: 0 },
  };
}
