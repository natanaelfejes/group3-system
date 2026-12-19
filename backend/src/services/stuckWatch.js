// After the backend moves a desk, look once when the move should be done. If the desk is not at the target, remember
// it in memory until the next move of that desk. Lost on restart, which is fine: it is a live flag.
const DESK_SPEED_MMS = 32;
const GRACE_S = 5;
const ARRIVED_MM = 2;

const moveBudgetMs = (startMm, targetMm) => (Math.abs(targetMm - startMm) / DESK_SPEED_MMS + GRACE_S) * 1000;

export function isStuck(startMm, targetMm, elapsedS, currentMm) {
  return Math.abs(currentMm - targetMm) > ARRIVED_MM && elapsedS * 1000 > moveBudgetMs(startMm, targetMm);
}

const realClock = {
  now: Date.now,
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
};

export function createStuckWatch(getPosition, { now, wait } = realClock) {
  const stuck = new Map(); // mac -> { mac, targetMm, positionMm, since }
  const latest = new Map(); // mac -> number of the newest watch; an older one gives up after its wait
  return {
    // Resolves after the check; callers do not await it.
    async watch(mac, startMm, targetMm) {
      const seq = (latest.get(mac) ?? 0) + 1;
      latest.set(mac, seq);
      stuck.delete(mac);
      const t0 = now();
      await wait(moveBudgetMs(startMm, targetMm) + 1000);
      if (latest.get(mac) !== seq) return; // a newer move to this desk replaced this one
      try {
        const positionMm = await getPosition(mac);
        if (isStuck(startMm, targetMm, (now() - t0) / 1000, positionMm)) stuck.set(mac, { mac, targetMm, positionMm, since: new Date(now()).toISOString() });
        else stuck.delete(mac);
      } catch {
        // desk unreachable: the health monitor reports that, not this check
      }
    },
    list: () => [...stuck.values()],
  };
}
