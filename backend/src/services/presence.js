// ===== "Active in the app" memory =====
// The browser sends a heartbeat when the user used their own HeightHub tab (mouse, keys, scroll). We keep one
// timestamp per user, in memory only: nothing is written to the database and nothing but the time is kept.
// The status rule is presenceStatus() in healthLogic.js. See docs/health-logic.md.
const MAX_USERS = 5000; // the endpoint has no auth yet: bounds memory if someone posts made-up ids

export function createPresence(now = Date.now) {
  const lastAppAt = new Map(); // userId -> ms
  return {
    beat(userId) {
      lastAppAt.delete(userId); // re-insert at the end, so the oldest entry is the first one
      lastAppAt.set(userId, now());
      if (lastAppAt.size > MAX_USERS) lastAppAt.delete(lastAppAt.keys().next().value);
    },
    remove: (userId) => lastAppAt.delete(userId), // the user switched sharing off
    // [[userId, ms], ...]
    all: () => [...lastAppAt],
  };
}
