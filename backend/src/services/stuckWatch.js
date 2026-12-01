// ===== Live stuck check =====
// After the backend moves a desk, look once when the move should be done. If the desk is not at the target (see
// isStuck), remember it in memory until the next move of that desk. Lost on restart, which is fine: it is a live flag.
import { isStuck, moveBudgetMs } from './anomalies.js';

const realClock = {
  now: Date.now,
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
};

export function createStuckWatch(getPosition, { now, wait } = realClock) {
  const stuck = new Map(); // mac -> { mac, targetMm, positionMm, since }
  return {
    // Resolves after the check; callers do not await it.
    async watch(mac, startMm, targetMm) {
      stuck.delete(mac);
      const t0 = now();
      await wait(moveBudgetMs(startMm, targetMm) + 1000);
      try {
        const positionMm = await getPosition(mac);
        if (isStuck(startMm, targetMm, (now() - t0) / 1000, positionMm)) stuck.set(mac, { mac, targetMm, positionMm, since: new Date(now()).toISOString() });
      } catch {
        // desk unreachable: the health monitor reports that, not this check
      }
    },
    list: () => [...stuck.values()],
  };
}
