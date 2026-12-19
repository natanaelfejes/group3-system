// The last time each user was active in the app, in memory only. At desk / On a break / Away comes from atDesk.js.
const MAX_USERS = 5000;

export function createPresence(now = Date.now) {
  const lastAppAt = new Map(); // userId -> ms
  return {
    beat(userId, state = 'active') {
      // Only input refreshes the time (the first beat counts as one). Re-insert at the end, so the oldest entry is first.
      const prev = lastAppAt.get(userId);
      lastAppAt.delete(userId);
      lastAppAt.set(userId, state === 'active' || prev === undefined ? now() : prev);
      if (lastAppAt.size > MAX_USERS) lastAppAt.delete(lastAppAt.keys().next().value);
    },
    remove: (userId) => lastAppAt.delete(userId), // the user switched sharing off
    all: () => [...lastAppAt], // [[userId, ms], ...]
  };
}
