// ===== The at-desk data of one person, from the database plus what is still in memory =====
import { getIntervals } from '../repositories/presenceIntervals.js';
import { makeDesk } from './atDesk.js';

// [{ a, b }] touching [fromMs, nowMs], or null when presence_intervals does not exist (then nothing is excluded).
export async function loadIntervals(atDesk, userId, fromMs, nowMs) {
  const stored = await getIntervals(userId, fromMs, nowMs);
  return stored === null ? null : [...stored, ...(atDesk?.memory(userId) ?? [])];
}

// The same as a desk for the stats (atDesk.js makeDesk), null when there is no data.
export async function loadDesk(atDesk, userId, fromMs, nowMs) {
  const list = await loadIntervals(atDesk, userId, fromMs, nowMs);
  return list && makeDesk(list);
}
