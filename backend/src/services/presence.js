// ===== "Active in the app" memory =====
// The browser sends a heartbeat every 30 s with its state. We keep one timestamp per user (the last time the state
// was active), in memory only: nothing is written to the database and nothing but the time is kept.
// The status rule is presenceStatus() in healthLogic.js. See docs/health-logic.md.

const MAX_USERS = 5000; // bounds memory

export function createPresence(now = Date.now) {
  const lastAppAt = new Map(); // userId -> ms
  return {
    beat(userId, state = 'active') {
      // Only input refreshes the time (the first beat counts as one), idle and locked beats do not.
      // Re-insert at the end, so the oldest entry is the first one.
      const prev = lastAppAt.get(userId);
      lastAppAt.delete(userId);
      lastAppAt.set(userId, state === 'active' || prev === undefined ? now() : prev);
      if (lastAppAt.size > MAX_USERS) {
        const oldest = lastAppAt.keys().next().value;
        lastAppAt.delete(oldest);
      }
    },
    remove(userId) { // the user switched sharing off
      return lastAppAt.delete(userId);
    },
    // [[userId, ms], ...]
    all: () => [...lastAppAt],
  };
}
