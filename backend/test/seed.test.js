// Tests for scripts/seed-demo.js: the generator (no database) and the command (needs TEST_DATABASE_URL, see health.test.js).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { testDbProblem } from './testDb.js';
import { generateRows, rng, PERSONAS } from '../scripts/seed-demo.js';
import { deskAnomalies } from '../src/services/anomalies.js';
import { buildStats } from '../src/services/insights.js';
import { runCases } from './cases.js';
import { snapshotUsage } from '../src/services/usageSnapshot.js';
import { upsertUsage } from '../src/repositories/usage.js';

const END = new Date(2026, 10, 27, 18).getTime(); // Friday 27 Nov 2026, 18:00 local
const gen = (persona, seed = 1, days = 28) => generateRows({ persona, days, endMs: END, random: rng(seed) });

// ===== the command =====
const DB_URL = process.env.TEST_DATABASE_URL;
const SKIP = DB_URL ? false : 'TEST_DATABASE_URL is not set (needs a throwaway Postgres on localhost)';
const SCHEMA = 'seed_test';
const AUTH = 'seed_test_auth';
const D1 = '11111111-1111-4111-8111-111111111111';
const USER = '55555555-5555-4555-8555-555555555555';
let db;
let dbUrl;

before(async () => {
  if (SKIP) return;
  const problem = testDbProblem(DB_URL);
  if (problem) throw new Error(`refusing to drop tables: ${problem}`);
  const admin = new pg.Client({ connectionString: DB_URL });
  await admin.connect();
  await admin.query(`drop schema if exists ${SCHEMA} cascade; drop schema if exists ${AUTH} cascade; create schema ${SCHEMA}; create schema ${AUTH};
    create table ${AUTH}.users (id uuid primary key default gen_random_uuid());`);
  await admin.end();
  dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  db = new pg.Pool({ connectionString: DB_URL, options: `-c search_path=${SCHEMA}`, max: 2 });
  await db.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8').replaceAll('auth.users', `${AUTH}.users`));
  await db.query(`insert into ${AUTH}.users (id) values ($1)`, [USER]);
  await db.query(`insert into users (user_id, name, email, role) values ($1, 'Eve', 'e@x.io', 'worker')`, [USER]);
});

after(async () => {
  await db?.query(`drop schema if exists ${SCHEMA} cascade; drop schema if exists ${AUTH} cascade`);
  await db?.end();
});

const seed = (args, env = { DATABASE_URL: dbUrl }) =>
  spawnSync(process.execPath, ['scripts/seed-demo.js', ...args], { env: { ...process.env, DATABASE_URL: '', ...env }, encoding: 'utf8' });

test("The seed generator gives the same rows for the same seed, realistic workdays, and different personas, and the command refuses without --user.", () => runCases([
  ['seed generator: same seed same rows, another seed other rows', () => {
    assert.deepEqual(gen('balanced', 5), gen('balanced', 5));
    assert.notDeepEqual(gen('balanced', 5), gen('balanced', 6));
  }],
  ['seed generator: weekdays only, inside the workday, never after the end, positions alternate within a day', () => {
    const rows = gen('balanced');
    assert.ok(rows.length > 100);
    for (const r of rows) {
      const t = r.recorded_at;
      assert.ok(![0, 6].includes(t.getDay()), `weekend row ${t}`);
      const h = t.getHours() + t.getMinutes() / 60;
      assert.ok(h >= 7.6 && h <= 17.4, `row at ${h}`);
      assert.ok(t.getTime() <= END);
    }
    rows.forEach((r, i) => {
      const prev = rows[i - 1];
      if (prev && prev.recorded_at.toDateString() === r.recorded_at.toDateString()) assert.notEqual(prev.position, r.position);
    });
  }],
  ['seed generator: no row inside the lunch gap, heights are two values +-8 mm', () => {
    const rows = gen('stander');
    const mins = (r) => r.recorded_at.getHours() * 60 + r.recorded_at.getMinutes();
    assert.deepEqual(rows.filter((r) => mins(r) > 12 * 60 + 15 && mins(r) < 12 * 60 + 30), []); // lunch is at least 12:15 to 12:30
    const spread = (position) => {
      const h = rows.filter((r) => r.position === position).map((r) => r.height_mm);
      return Math.max(...h) - Math.min(...h);
    };
    assert.ok(spread('sitting') <= 16 && spread('sitting') > 0);
    assert.ok(spread('standing') <= 16);
    assert.ok(rows.every((r) => r.height_mm >= 600 && r.height_mm <= 1400));
  }],
  ['seed generator: personas differ, sit-heavy stands least and stander most, and so do their goals', () => {
    const goal = (persona) => buildStats(gen(persona), END, 7).recommendation;
    const stand = (persona) => buildStats(gen(persona), END, 28).days.reduce((s, d) => s + d.standingMin, 0);
    assert.ok(stand('sit-heavy') < stand('balanced') && stand('balanced') < stand('stander'));
    assert.ok(goal('sit-heavy').goalMin < goal('balanced').goalMin && goal('balanced').goalMin < goal('stander').goalMin);
    assert.deepEqual(Object.keys(PERSONAS), ['sit-heavy', 'balanced', 'stander']);
  }],
  ['seed command: refuses without --user or with a bad one, a run without --write is a dry run that needs no database', () => {
    const none = seed([], {});
    assert.equal(none.status, 1);
    assert.match(none.stderr, /--user/);
    assert.equal(seed(['--user', 'nope'], {}).status, 1);
    const dry = seed(['--user', USER], {});
    assert.equal(dry.status, 0);
    assert.match(dry.stdout, /sit-heavy/);
    assert.match(dry.stdout, /nothing written/);
    assert.equal(seed(['--user', USER, '--write'], {}).status, 1); // no DATABASE_URL
  }],
]));

test("Writing seed and usage data needs --write, refuses a second run without --replace, and stores one usage row per desk per day.", { skip: SKIP }, () => runCases([
  ['snapshotUsage: one row per desk per day, a second run overwrites it, an unreachable desk is skipped', async () => {
    await db.query(`insert into desks (desk_id, manufacturer, mac_address) values ($1, 'x', 'aa:bb:cc:dd:ee:01')`, [D1]); // this case brings its own desk
    await db.query('delete from desk_usage_daily');
    const counters = { 'aa:bb:cc:dd:ee:01': { usage: { sitStandCounter: 10, activationsCounter: 20 }, lastErrors: [{}, {}] } };
    const deps = {
      listDesks: async () => (await db.query('select desk_id, mac_address from desks')).rows,
      getDesk: async (mac) => { if (!counters[mac]) throw new Error('off'); return counters[mac]; },
      save: (id, day, c) => upsertUsage(id, day, c, db),
    };
    const now = Date.parse('2026-12-01T10:00:00Z');
    await snapshotUsage(deps, now);
    counters['aa:bb:cc:dd:ee:01'].usage.sitStandCounter = 15;
    await snapshotUsage(deps, now + 3_600_000);
    const { rows } = await db.query('select desk_id, day::text as day, sit_stand_total, activations_total, error_count from desk_usage_daily');
    assert.deepEqual(rows, [{ desk_id: D1, day: '2026-12-01', sit_stand_total: 15, activations_total: 20, error_count: 2 }]);
    await db.query('delete from desk_usage_daily; delete from desks');
  }],
  ['seed command: without --write nothing is written even with a database', async () => {
    const dry = seed(['--user', USER]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /nothing written/);
    assert.equal((await db.query('select count(*)::int as n from health where user_id = $1', [USER])).rows[0].n, 0);
  }],
  ['seed command: writes rows with heights, refuses to run twice, --replace starts over', async () => {
    const run = seed(['--user', USER, '--seed', '3', '--write']);
    assert.equal(run.status, 0, run.stderr);
    const { rows } = await db.query('select count(*)::int as n, count(height_mm)::int as h from health where user_id = $1', [USER]);
    assert.ok(rows[0].n > 100);
    assert.equal(rows[0].h, rows[0].n);
    const again = seed(['--user', USER, '--write']);
    assert.equal(again.status, 1);
    assert.match(again.stderr, /already has/);
    assert.equal((await db.query('select count(*)::int as n from health where user_id = $1', [USER])).rows[0].n, rows[0].n);
    const preview = seed(['--user', USER, '--seed', '3', '--replace']); // dry run: says how many rows it would delete
    assert.equal(preview.status, 0, preview.stderr);
    assert.match(preview.stdout, new RegExp(`--replace will delete ${rows[0].n} existing rows`));
    assert.equal((await db.query('select count(*)::int as n from health where user_id = $1', [USER])).rows[0].n, rows[0].n);
    const replaced = seed(['--user', USER, '--seed', '3', '--replace', '--write']);
    assert.equal(replaced.status, 0, replaced.stderr);
    assert.match(replaced.stdout, new RegExp(`will delete ${rows[0].n} existing rows`));
    assert.equal((await db.query('select count(*)::int as n from health where user_id = $1', [USER])).rows[0].n, rows[0].n); // same seed, same count
  }],
  ['seed command: writes 28 days of desk usage for the user\'s desk, only yesterday is unusual, rerun needs --replace', async () => {
    const { rows: [desk] } = await db.query(`insert into desks (manufacturer, mac_address, user_id) values ('x', 'aa:bb:cc:dd:ee:09', $1) returning desk_id`, [USER]);
    const run = seed(['--user', USER, '--seed', '3', '--replace', '--write']);
    assert.equal(run.status, 0, run.stderr);
    const usage = () => db.query('select desk_id, day::text as day, sit_stand_total, activations_total, error_count from desk_usage_daily order by day');
    const { rows } = await usage();
    assert.equal(rows.length, 28);
    const today = new Date().toISOString().slice(0, 10);
    assert.ok(rows.every((r) => r.day < today));
    const flags = deskAnomalies(rows, today);
    assert.deepEqual([...new Set(flags.map((f) => f.metric))].sort(), ['activations', 'errors', 'sit_stand']);
    assert.ok(flags.every((f) => f.deskId === desk.desk_id && f.day === rows[27].day));
    assert.equal(seed(['--user', USER, '--write']).status, 1); // health rows already there, nothing more written
    assert.equal((await usage()).rows.length, 28);
    await db.query('delete from health');
    const again = seed(['--user', USER, '--write']);
    assert.equal(again.status, 1);
    assert.match(again.stderr, /desk_usage_daily rows/);
  }],
]));
