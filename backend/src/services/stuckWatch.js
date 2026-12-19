// After the backend moves a desk, look once when the move should be done. If the desk is not at the target, remember
// it in memory until the next move of that desk. Lost on restart, which is fine: it is a live flag.
const DESK_SPEED_MMS = 32;
const GRACE_S = 5;
const ARRIVED_MM = 2;

const moveBudgetMs = (startMm, targetMm) => (Math.abs(targetMm - startMm) / DESK_SPEED_MMS + GRACE_S) * 1000;

const realWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());

export function createStuckWatch(getPosition, wait = realWait) {
  const stuck = new Map(); // mac -> { mac, targetMm, positionMm }
  const latest = new Map(); // mac -> number of the newest watch; an older one gives up after its wait
  return {
    // Resolves after the check; callers do not await it.
    async watch(mac, startMm, targetMm) {
      const seq = (latest.get(mac) ?? 0) + 1;
      latest.set(mac, seq);
      stuck.delete(mac);
      await wait(moveBudgetMs(startMm, targetMm) + 1000);
      if (latest.get(mac) !== seq) return; // a newer move to this desk replaced this one
      try {
        const positionMm = await getPosition(mac);
        if (Math.abs(positionMm - targetMm) > ARRIVED_MM) stuck.set(mac, { mac, targetMm, positionMm });
      } catch {
        // desk unreachable: the health monitor reports that, not this check
      }
    },
    list: () => [...stuck.values()],
  };
}
