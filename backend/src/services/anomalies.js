const DESK_SPEED_MMS = 32;
const STUCK_GRACE_S = 5;
const ARRIVED_MM = 2;

// 'YYYY-MM-DD' of the server's local day.
export const localDay = (now) => new Date(now).toLocaleDateString('en-CA');

// Stuck when the target is not reached within the move time (32 mm/s) plus 5 s.
export function isStuck(startMm, targetMm, elapsedS, currentMm) {
  if (Math.abs(currentMm - targetMm) <= ARRIVED_MM) return false;
  return elapsedS > Math.abs(targetMm - startMm) / DESK_SPEED_MMS + STUCK_GRACE_S;
}
export const moveBudgetMs = (startMm, targetMm) => (Math.abs(targetMm - startMm) / DESK_SPEED_MMS + STUCK_GRACE_S) * 1000;
