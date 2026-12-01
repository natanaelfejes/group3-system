// ===== Desk anomaly flags for the maintenance role (see docs/health-logic.md, "Anomalies") =====
// Pure functions: rows in, flags out. Days are 'YYYY-MM-DD' strings in the server's local day.
const HISTORY_DAYS = 14;
const MIN_HISTORY = 7;
const Z_LIMIT = 3.5;
const DESK_SPEED_MMS = 32;
const STUCK_GRACE_S = 5;
const ARRIVED_MM = 2;

export function median(values) {
  const v = [...values].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// Robust z-score: 0.6745 * (x - median) / MAD. null when the MAD is 0 (more than half the history is the same value).
export function robustZ(x, history) {
  const med = median(history);
  const mad = median(history.map((h) => Math.abs(h - med)));
  return mad === 0 ? null : (0.6745 * (x - med)) / mad;
}

// Is the value unusual against its history? Needs 7 earlier days. A history with MAD 0 flags a difference of more than 2 from the median.
function check(x, history) {
  if (history.length < MIN_HISTORY) return null;
  const med = median(history);
  const z = robustZ(x, history);
  const flagged = z === null ? Math.abs(x - med) > 2 : Math.abs(z) > Z_LIMIT;
  return flagged ? { median: med, z } : null;
}

const WHAT = {
  sit_stand: ['sit/stand moves', 'sit/stand move'],
  activations: ['activations', 'activation'],
  errors: ['errors', 'error'],
};
const reason = (metric, value, med) => {
  const [many, one] = WHAT[metric];
  return `${value < med ? 'only ' : ''}${value} ${value === 1 ? one : many} yesterday, usually ${Math.round(med)}`;
};

// 'YYYY-MM-DD' of the server's local day. Used for the snapshot's day and for "today" here, so both agree.
export const localDay = (now) => new Date(now).toLocaleDateString('en-CA');

function dayBefore(day) {
  return new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
}

// rows: [{ desk_id, day, sit_stand_total, activations_total, error_count }] in any order, for any number of desks.
// today: 'YYYY-MM-DD'. Only yesterday is judged, against the up to 14 days before it.
// The counters are running totals, so a day's value is its total minus the previous day's. A missing day or a counter
// that went down (desk restart) gives no value for that day.
// Returns [{ deskId, metric, value, median, z, day, reason }].
export function deskAnomalies(rows, today) {
  const byDesk = new Map();
  for (const r of rows) {
    if (r.day >= today) continue; // today is not over yet
    if (!byDesk.has(r.desk_id)) byDesk.set(r.desk_id, []);
    byDesk.get(r.desk_id).push(r);
  }
  const out = [];
  for (const [deskId, list] of byDesk) {
    list.sort((a, b) => (a.day < b.day ? -1 : 1));
    const delta = (key) => (r, i) => {
      const prev = list[i - 1];
      const d = prev && r[key] != null && prev[key] != null && prev.day === dayBefore(r.day) ? r[key] - prev[key] : null;
      return d !== null && d >= 0 ? d : null;
    };
    const series = {
      sit_stand: list.map(delta('sit_stand_total')),
      activations: list.map(delta('activations_total')),
      errors: list.map((r) => r.error_count),
    };
    const last = list.length - 1;
    const day = list[last].day;
    if (day !== dayBefore(today)) continue; // only yesterday is judged
    const since = new Date(Date.parse(day) - HISTORY_DAYS * 86_400_000).toISOString().slice(0, 10);
    for (const [metric, values] of Object.entries(series)) {
      const x = values[last];
      if (x === null) continue;
      const history = values.filter((v, i) => i < last && v !== null && list[i].day >= since);
      const hit = check(x, history);
      if (hit) out.push({ deskId, metric, value: x, median: hit.median, z: hit.z, day, reason: reason(metric, x, hit.median) });
    }
  }
  return out;
}

// True when the desk has not reached the target within the time the move should take plus 5 s.
// The simulator moves 32 mm/s. currentMm is where the desk is now.
export function isStuck(startMm, targetMm, elapsedS, currentMm) {
  if (Math.abs(currentMm - targetMm) <= ARRIVED_MM) return false;
  return elapsedS > Math.abs(targetMm - startMm) / DESK_SPEED_MMS + STUCK_GRACE_S;
}
export const moveBudgetMs = (startMm, targetMm) => (Math.abs(targetMm - startMm) / DESK_SPEED_MMS + STUCK_GRACE_S) * 1000;
