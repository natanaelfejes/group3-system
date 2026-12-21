// Memory only: one timestamp per user, nothing is written to the database.

const MAX_USERS = 5000; // bounds memory

export function createPresence(now = Date.now) {
  const lastAppAt = new Map(); // userId -> ms
  return {
    beat(userId, state = 'active') {
      // Only input refreshes the time; re-insert at the end so the oldest entry is first.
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
