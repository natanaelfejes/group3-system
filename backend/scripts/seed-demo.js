// Demo data: fake health rows (position and desk height) for the given users, from a small generative model.
// Usage (in backend/): DATABASE_URL=... node scripts/seed-demo.js --user <uuid> [--user <uuid> ...] [--days 28] [--seed 1] [--write] [--replace]
// Users get the personas sit-heavy, balanced and stander in turn. Same --seed and same day give the same rows.
// It never runs without an explicit --user, and it is a dry run unless --write is given. Rows already in the window
// stop it, unless --replace deletes them first (the summary says how many). Seed dedicated demo accounts only.
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { buildStats, dayStarts, HISTORY_DAYS } from '../src/services/insights.js';

const MIN = 60_000;
export const PERSONAS = {
  'sit-heavy': { sitMin: 90, standMin: 8 }, // mean minutes per sit and per stand
  balanced: { sitMin: 45, standMin: 15 },
  stander: { sitMin: 30, standMin: 25 },
};
const NAMES = Object.keys(PERSONAS);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Small seeded generator (mulberry32), so a run can be repeated.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Rows [{ position, recorded_at: Date, height_mm }] oldest first, for `days` days ending at endMs.
// Workday about 08:00-17:00 on Monday to Friday, no change during a lunch gap of 45-60 min around 12:00.
// The desk is lowered when leaving for lunch and at the end of the day.
// Dwell times are exponential (a Markov chain over sit and stand), heights are the person's own two heights +-8 mm.
export function generateRows({ persona, days, endMs, random }) {
  const { sitMin, standMin } = PERSONAS[persona];
  const base = { sitting: 700 + Math.floor(random() * 80), standing: 1000 + Math.floor(random() * 130) };
  const height = (position) => base[position] + Math.round((random() + random() - 1) * 8);
  const rows = [];
  for (const dayStart of dayStarts(endMs, days)) {
    const d = new Date(dayStart);
    if (d.getDay() === 0 || d.getDay() === 6) continue;
    const at = (h, jitterMin) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).getTime() + Math.round((random() - 0.5) * 2 * jitterMin) * MIN;
    const start = at(8, 20);
    const end = at(17, 20);
    const lunchStart = at(12, 15);
    const lunchEnd = lunchStart + (45 + Math.floor(random() * 16)) * MIN;
    const pace = 0.8 + 0.4 * random(); // some days are more active than others
    let position = 'sitting';
    let t = start;
    const push = () => start <= endMs && t <= endMs && rows.push({ position, recorded_at: new Date(t), height_mm: height(position) });
    push();
    for (;;) {
      t += Math.max(5, -(position === 'sitting' ? sitMin : standMin * pace) * Math.log(1 - random())) * MIN;
      if (t >= lunchStart && t < lunchEnd) {
        if (position === 'standing') {
          t = lunchStart;
          position = 'sitting';
          push(); // the desk is lowered when leaving for lunch
        }
        t = lunchEnd;
      }
      if (t >= end || t > endMs) break;
      position = position === 'sitting' ? 'standing' : 'sitting';
      push();
    }
    if (position === 'standing' && end <= endMs) {
      t = end;
      position = 'sitting';
      push(); // lowered again at the end of the day
    }
  }
  return rows;
}

// Daily usage rows [{ day, sit_stand_total, activations_total, error_count }] for one desk, the `days` days before today
// (UTC, 'YYYY-MM-DD'), oldest first. With anomaly the last day (yesterday) is clearly off: many errors and a burst of moves.
export function generateUsage({ days, endMs, random, anomaly = false }) {
  let sitStand = 200 + Math.floor(random() * 100);
  let activations = 2 * sitStand;
  return Array.from({ length: days }, (_, i) => {
    const bad = anomaly && i === days - 1;
    const moves = bad ? 90 : 14 + Math.floor(random() * 9);
    sitStand += moves;
    activations += 2 * moves + Math.floor(random() * 4);
    return {
      day: new Date(endMs - (days - i) * 86_400_000).toISOString().slice(0, 10),
      sit_stand_total: sitStand,
      activations_total: activations,
      error_count: bad ? 23 : Math.floor(random() * 3),
    };
  });
}

async function main() {
  const { values } = parseArgs({
    options: {
      user: { type: 'string', multiple: true },
      days: { type: 'string', default: String(HISTORY_DAYS) },
      seed: { type: 'string', default: '1' },
      write: { type: 'boolean', default: false },
      replace: { type: 'boolean', default: false },
    },
  });
  const users = values.user ?? [];
  const days = Number(values.days);
  const seed = Number(values.seed);
  const fail = (msg) => {
    console.error(`seed-demo: ${msg}`);
    process.exit(1);
  };
  if (!users.length) fail('give at least one --user <uuid>. Nothing is seeded for "all users".');
  if (users.some((u) => !UUID.test(u))) fail('every --user must be a uuid');
  if (!Number.isInteger(days) || days < 1 || days > 90) fail('--days must be a whole number from 1 to 90');
  if (!Number.isInteger(seed)) fail('--seed must be a whole number');

  const now = Date.now();
  const plan = users.map((userId, i) => {
    const persona = NAMES[i % NAMES.length];
    const rows = generateRows({ persona, days, endMs: now, random: rng(seed * 1000 + i) });
    const rec = buildStats(rows, now, 7).recommendation;
    return { userId: userId.toLowerCase(), persona, rows, rec };
  });
  for (const p of plan) console.log(`${p.userId}  ${p.persona.padEnd(9)}  ${String(p.rows.length).padStart(4)} rows  goal ${p.rec.goalMin} min, sit limit ${p.rec.sitBoutMin} min, baseline ${p.rec.baselineMin ?? '-'} min`);
  // One anomalous day yesterday, on the first user's desk. The desk is found at write time (users without a desk get none).
  const usage = (i) => generateUsage({ days: Math.min(days, 28), endMs: now, random: rng(seed * 1000 + 500 + i), anomaly: i === 0 });
  console.log(`desk usage: ${Math.min(days, 28)} days per user's desk, the first user's desk gets an unusual day yesterday`);
  const from = new Date(dayStarts(now, days)[0]);
  const { pool } = values.write || values.replace ? await import('../src/db.js') : { pool: null };
  if (values.write && !pool) fail('DATABASE_URL is not set');
  if (values.replace && pool)
    for (const p of plan) {
      const { rows: found } = await pool.query('select count(*)::int as n from health where user_id = $1 and recorded_at >= $2', [p.userId, from]);
      console.log(`${p.userId}  --replace will delete ${found[0].n} existing rows since ${from.toISOString()}`);
    }
  if (values.replace && !pool) console.log('--replace: DATABASE_URL is not set, cannot count the rows it would delete');
  if (!values.write) {
    await pool?.end();
    return console.log('dry run: nothing written. Add --write to write.');
  }
  const client = await pool.connect();
  try {
    await client.query('begin');
    for (const p of plan) {
      const { rows: found } = await client.query('select count(*)::int as n from health where user_id = $1 and recorded_at >= $2', [p.userId, from]);
      if (found[0].n && !values.replace) throw new Error(`${p.userId} already has ${found[0].n} health rows since ${from.toISOString()}; use --replace to delete them first`);
      if (found[0].n) await client.query('delete from health where user_id = $1 and recorded_at >= $2', [p.userId, from]);
    }
    for (const [i, p] of plan.entries()) {
      const desk = (await client.query('select desk_id from desks where user_id = $1', [p.userId])).rows[0];
      if (!desk) {
        console.log(`${p.userId}  no desk assigned, no usage rows`);
        continue;
      }
      const rows = usage(i);
      const { rows: have } = await client.query('select count(*)::int as n from desk_usage_daily where desk_id = $1 and day >= $2', [desk.desk_id, rows[0].day]);
      if (have[0].n && !values.replace) throw new Error(`${p.userId} already has ${have[0].n} desk_usage_daily rows; use --replace to delete them first`);
      await client.query('delete from desk_usage_daily where desk_id = $1 and day >= $2', [desk.desk_id, rows[0].day]);
      await client.query(
        'insert into desk_usage_daily select $1, * from unnest($2::date[], $3::int[], $4::int[], $5::int[])',
        [desk.desk_id, rows.map((r) => r.day), rows.map((r) => r.sit_stand_total), rows.map((r) => r.activations_total), rows.map((r) => r.error_count)],
      );
    }
    for (const p of plan) {
      await client.query(
        'insert into health (user_id, position, recorded_at, height_mm) select $1, * from unnest($2::text[], $3::timestamptz[], $4::int[])',
        [p.userId, p.rows.map((r) => r.position), p.rows.map((r) => r.recorded_at), p.rows.map((r) => r.height_mm)],
      );
    }
    await client.query('commit');
    console.log('done');
  } catch (err) {
    await client.query('rollback');
    console.error(`seed-demo: ${err.message || err.code}`);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
