// Fake health rows for demo accounts only; a dry run unless --write. Usage: docs/health-logic.md.
import { parseArgs } from 'node:util';
import { UUID } from '../src/repositories/helpers.js';
import { buildStats, dayStarts, HISTORY_DAYS } from '../src/services/insights.js';

const MIN = 60_000;
const PERSONAS = {
  'sit-heavy': { sitMin: 90, standMin: 8 }, // mean minutes per sit and per stand
  balanced: { sitMin: 45, standMin: 15 },
  stander: { sitMin: 30, standMin: 25 },
};
const NAMES = Object.keys(PERSONAS);

// Workday 08:00-17:00 Mon-Fri with a lunch gap. Each sit or stand lasts 50-150% of the persona's mean.
function generateRows(persona, days, endMs) {
  const { sitMin, standMin } = PERSONAS[persona];
  const base = { sitting: 700 + Math.floor(Math.random() * 80), standing: 1000 + Math.floor(Math.random() * 130) };
  const height = (position) => base[position] + Math.round((Math.random() + Math.random() - 1) * 8);
  const rows = [];
  for (const dayStart of dayStarts(endMs, days)) {
    const d = new Date(dayStart);
    if (d.getDay() === 0 || d.getDay() === 6) continue;
    const at = (h, jitterMin) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).getTime() + Math.round((Math.random() - 0.5) * 2 * jitterMin) * MIN;
    const start = at(8, 20);
    const end = at(17, 20);
    const lunchStart = at(12, 15);
    const lunchEnd = lunchStart + (45 + Math.floor(Math.random() * 16)) * MIN;
    const pace = 0.8 + 0.4 * Math.random(); // some days are more active than others
    let position = 'sitting';
    let t = start;
    const push = () => start <= endMs && t <= endMs && rows.push({ position, recorded_at: new Date(t), height_mm: height(position) });
    push();
    for (;;) {
      const mean = position === 'sitting' ? sitMin : standMin * pace;
      t += Math.max(5, mean * (0.5 + Math.random())) * MIN;
      if (t >= lunchStart && t < lunchEnd) {
        if (position === 'standing') {
          t = lunchStart;
          position = 'sitting';
          push(); // lowered for lunch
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
      push(); // lowered at the end of the day
    }
  }
  return rows;
}

async function main() {
  const { values } = parseArgs({
    options: {
      user: { type: 'string', multiple: true },
      days: { type: 'string', default: String(HISTORY_DAYS) },
      write: { type: 'boolean', default: false },
      replace: { type: 'boolean', default: false },
    },
  });
  const users = values.user ?? [];
  const days = Number(values.days);
  const fail = (msg) => {
    console.error(`seed-demo: ${msg}`);
    process.exit(1);
  };
  if (!users.length) fail('give at least one --user <uuid>. Nothing is seeded for "all users".');
  if (users.some((u) => !UUID.test(u))) fail('every --user must be a uuid');
  if (!Number.isInteger(days) || days < 1 || days > 90) fail('--days must be a whole number from 1 to 90');

  const now = Date.now();
  const plan = users.map((userId, i) => {
    const persona = NAMES[i % NAMES.length];
    const rows = generateRows(persona, days, now);
    const rec = buildStats(rows, now, 7).recommendation;
    return { userId: userId.toLowerCase(), persona, rows, rec };
  });
  for (const p of plan) console.log(`${p.userId}  ${p.persona.padEnd(9)}  ${String(p.rows.length).padStart(4)} rows  goal ${p.rec.goalMin} min, sit limit ${p.rec.sitBoutMin} min, baseline ${p.rec.baselineMin ?? '-'} min`);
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

await main();
