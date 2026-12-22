// Finds desks that did not reach the height they were sent to.
// Flags stay in memory until the desk's next move; lost on restart, which is fine for a live flag.
const DESK_SPEED_MMS = 32;
const GRACE_S = 6;
const ARRIVED_MM = 2;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());

export function createStuckWatch(getPosition) {
  const stuck = new Map(); // mac -> { mac, targetMm, positionMm }
  const latest = new Map(); // mac -> number of the newest watch; an older one gives up after its wait
  return {
    // Checks once, when the desk should have arrived. Callers do not await it.
    async watch(mac, startMm, targetMm) {
      const seq = (latest.get(mac) ?? 0) + 1;
      latest.set(mac, seq);
      stuck.delete(mac);
      await wait((Math.abs(targetMm - startMm) / DESK_SPEED_MMS + GRACE_S) * 1000);
      if (latest.get(mac) !== seq) return; // a newer move to this desk replaced this one
      try {
        const positionMm = await getPosition(mac);
        if (latest.get(mac) !== seq) return;
        if (Math.abs(positionMm - targetMm) > ARRIVED_MM) stuck.set(mac, { mac, targetMm, positionMm });
      } catch {
        // desk unreachable: the health monitor reports that, not this check
      }
    },
    list: () => [...stuck.values()],
  };
}
