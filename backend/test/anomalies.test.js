// Pure anomaly functions (services/anomalies.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deskAnomalies } from '../src/services/anomalies.js';

const TODAY = '2026-12-01';
const dayN = (n) => new Date(Date.parse(TODAY) - n * 86_400_000).toISOString().slice(0, 10); // n days ago
// `days` rows ending yesterday: per-day deltas and error counts from the arrays (oldest first), totals start at 1000.
function history(deskId, moves, errors) {
  let s = 1000;
  let a = 500;
  return moves.map((m, i) => ({ desk_id: deskId, day: dayN(moves.length - i), sit_stand_total: (s += m), activations_total: (a += 2 * m), error_count: errors[i] }));
}
const calm = (n) => Array.from({ length: n }, (_, i) => 10 + (i % 3)); // 10, 11, 12, 10 ...

test('deskAnomalies: a spike in errors is flagged with a plain reason', () => {
  const errors = [...Array(13).fill(1), 23];
  const rows = history('d1', calm(14), errors);
  const out = deskAnomalies(rows, TODAY);
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].deskId, out[0].metric, out[0].value, out[0].median, out[0].day], ['d1', 'errors', 23, 1, dayN(1)]);
  assert.equal(out[0].reason, '23 errors yesterday, usually 1');
});
