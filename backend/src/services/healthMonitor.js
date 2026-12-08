// ===== Loop that polls the assigned desks and writes sit/stand periods to the health table =====
// The decisions are in healthLogic.js. This file only does the I/O, and gets its helpers as `deps`
// so a test can pass fakes:
//   listAssignedDesks() -> [{ user_id, mac_address }]
//   getHeight(mac)      -> height in mm
//   getLast(userId)     -> the user's newest health row or null
//   record(userId, position, at, heightMm)
import { createTracker } from './healthLogic.js';

export function createMonitor(deps, config = {}) {
  const trackers = new Map(); // user_id -> { mac, tracker }
  const lastError = new Map(); // key -> last logged message, so a long outage logs once, not every poll

  const report = (key, err) => {
    const message = err ? (err.message || err.code || 'unknown error') : null;
    if (lastError.get(key) === message) return;
    message === null ? lastError.delete(key) : lastError.set(key, message);
    if (message) console.error(`Health monitor (${key}): ${message}`);
  };

  async function trackDesk({ user_id: userId, mac_address: mac }) {
    try {
      let entry = trackers.get(userId);
      if (entry?.mac !== mac) {
        const last = await deps.getLast(userId);
        const seed = last && { position: last.position, since: new Date(last.recorded_at).getTime() };
        entry = { mac, tracker: createTracker(config, seed), pending: [] };
        trackers.set(userId, entry);
      }
      const height = await deps.getHeight(mac);
      if (!Number.isFinite(height)) throw new Error('desk gave no height');
      const change = entry.tracker.observe(height);
      if (change) entry.pending.push({ ...change, heightMm: height }); // the height that settled the change
      // A failed write stays in `pending` and is retried on the next poll with the same change,
      // so the real period start (and the tracker's lastMovedAt) are kept.
      // Stop if the user was forgotten while this poll ran (their data was erased)
      while (entry.pending.length && trackers.get(userId) === entry) {
        const next = entry.pending[0];
        await deps.record(userId, next.position, new Date(next.since), next.heightMm);
        entry.pending.shift();
      }
      report(mac, null);
    } catch (err) {
      report(mac, err);
    }
  }

  // One pass over all assigned desks. Never throws.
  async function tick() {
    try {
      const desks = await deps.listAssignedDesks();
      await Promise.all(desks.map(trackDesk));
      // Forget trackers whose user no longer has that desk (reassigned or unassigned).
      const current = new Set(desks.map((d) => `${d.user_id}|${d.mac_address}`));
      for (const [userId, entry] of trackers) if (!current.has(`${userId}|${entry.mac}`)) trackers.delete(userId);
      report('desk list', null);
    } catch (err) {
      report('desk list', err);
    }
  }

  return {
    tick,
    // Drops the user's tracker and any row waiting to be written (their data was erased)
    forget: (userId) => {
      const entry = trackers.get(userId);
      if (entry) entry.pending.length = 0;
      trackers.delete(userId);
    },
    // { position, since, lastMovedAt } for this user, or null if the loop has not seen their desk
    snapshot: (userId) => trackers.get(userId)?.tracker.snapshot() ?? null,
    // Map of desk mac -> time the desk last moved (null if not seen moving since the backend started)
    lastMovedByMac: () => new Map([...trackers.values()].map((e) => [e.mac, e.tracker.snapshot().lastMovedAt])),
  };
}

// Runs monitor.tick() every pollMs, the next one only after the previous has finished. Returns stop().
export function startLoop(monitor, pollMs) {
  let timer;
  let stopped = false;
  const run = async () => {
    await monitor.tick();
    if (!stopped) timer = setTimeout(run, pollMs);
  };
  run();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
