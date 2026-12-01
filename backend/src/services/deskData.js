// ===== The at-desk data of one person, from the database plus what is still in memory =====
import { getBounds, getIntervals } from '../repositories/presenceIntervals.js';
import { makeDesk } from './atDesk.js';

// [{ a, b }] touching [fromMs, nowMs], or null when presence_intervals does not exist (then nothing is excluded).
export async function loadIntervals(atDesk, userId, fromMs, nowMs) {
  const stored = await getIntervals(userId, fromMs, nowMs);
  return stored === null ? null : [...stored, ...(atDesk?.memory(userId) ?? [])];
}

// The same as a desk for the stats (atDesk.js makeDesk). null (count everything) when the person is not sharing now,
// has no interval at all, or the table is missing. Before their earliest stored interval ever, time counts raw.
export async function loadDesk(atDesk, userId, fromMs, nowMs) {
  if (!atDesk?.known(userId)) return null;
  const list = await loadIntervals(atDesk, userId, fromMs, nowMs);
  const bounds = list && (await getBounds(userId));
  if (!bounds) return null;
  const memory = atDesk.memory(userId);
  const first = Math.min(bounds.first ?? Infinity, ...memory.map((i) => i.a));
  return first === Infinity ? null : makeDesk(list, first);
}
