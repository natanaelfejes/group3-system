// Pure anomaly functions (services/anomalies.js), the stuck watch and GET /api/maintenance/anomalies.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { testDbProblem } from './testDb.js';
import { robustZ, deskAnomalies, isStuck, median } from '../src/services/anomalies.js';
import { createStuckWatch } from '../src/services/stuckWatch.js';
import { snapshotUsage } from '../src/services/usageSnapshot.js';
import { upsertUsage } from '../src/repositories/usage.js';
import { maintenanceRouter } from '../src/routes/maintenance.js';

const TODAY = '2026-12-01';
const dayN = (n) => new Date(Date.parse(TODAY) - n * 86_400_000).toISOString().slice(0, 10); // n days ago
// `days` rows ending yesterday: per-day deltas and error counts from the arrays (oldest first), totals start at 1000.
function history(deskId, moves, errors) {
  let s = 1000;
  let a = 500;
  return moves.map((m, i) => ({ desk_id: deskId, day: dayN(moves.length - i), sit_stand_total: (s += m), activations_total: (a += 2 * m), error_count: errors[i] }));
}
const calm = (n) => Array.from({ length: n }, (_, i) => 10 + (i % 3)); // 10, 11, 12, 10 ...

test('robustZ: 0.6745 * (x - median) / MAD, null when MAD is 0', () => {
  assert.equal(median([1, 3, 2, 10]), 2.5);
  // history 1..5: median 3, MAD 1
  assert.ok(Math.abs(robustZ(10, [1, 2, 3, 4, 5]) - 0.6745 * 7) < 1e-9);
  assert.ok(Math.abs(robustZ(0, [1, 2, 3, 4, 5]) + 0.6745 * 3) < 1e-9);
  assert.equal(robustZ(5, [2, 2, 2, 2, 2, 3]), null);
});

test('deskAnomalies: a spike in errors is flagged with a plain reason', () => {
  const errors = [...Array(13).fill(1), 23];
  const rows = history('d1', calm(14), errors);
  const out = deskAnomalies(rows, TODAY);
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].deskId, out[0].metric, out[0].value, out[0].median, out[0].day], ['d1', 'errors', 23, 1, dayN(1)]);
  assert.equal(out[0].reason, '23 errors yesterday, usually 1');
});

test('deskAnomalies: MAD 0 flags a move of more than 2 either way', () => {
  const same = Array(13).fill(1);
  assert.equal(deskAnomalies(history('d1', calm(14), [...same, 3]), TODAY).length, 0); // 3 is not > 1 + 2
  const out = deskAnomalies(history('d1', calm(14), [...same, 4]), TODAY);
  assert.deepEqual(out.map((o) => [o.metric, o.z]), [['errors', null]]);
  const five = Array(13).fill(5);
  assert.equal(deskAnomalies(history('d1', calm(14), [...five, 3]), TODAY).length, 0); // 3 is not < 5 - 2
  assert.equal(deskAnomalies(history('d1', calm(14), [...five, 2]), TODAY).length, 1);
});

test('deskAnomalies: fewer than 7 prior days gives no flag', () => {
  assert.deepEqual(deskAnomalies(history('d1', calm(7), [...Array(6).fill(1), 50]), TODAY), []); // 6 prior values
  assert.equal(deskAnomalies(history('d1', calm(8), [...Array(7).fill(1), 50]), TODAY).length, 1); // 7 prior values
});

test('deskAnomalies: sit/stand and activation deltas come from running totals, a drop is flagged too', () => {
  const moves = [...calm(13), 90];
  const out = deskAnomalies(history('d1', moves, Array(14).fill(0)), TODAY);
  assert.deepEqual(out.map((o) => o.metric).sort(), ['activations', 'sit_stand']);
  assert.match(out.find((o) => o.metric === 'sit_stand').reason, /^90 sit\/stand moves yesterday, usually 1\d$/);
  const quiet = deskAnomalies(history('d1', [...Array(13).fill(0).map((_, i) => 40 + (i % 5)), 0], Array(14).fill(0)), TODAY);
  assert.ok(quiet.some((o) => o.metric === 'sit_stand' && o.value === 0));
});

test('deskAnomalies: a desk whose newest row is older than yesterday is not judged', () => {
  const rows = history('d1', calm(14), [...Array(12).fill(1), 23, 1]).filter((r) => r.day !== dayN(1));
  assert.deepEqual(deskAnomalies(rows, TODAY), []);
});

test('deskAnomalies: below the median says "only N", and the median is a whole number', () => {
  const out = deskAnomalies(history('d1', [...Array(13).fill(0).map((_, i) => 40 + (i % 4)), 0], Array(14).fill(0)), TODAY);
  assert.equal(out.find((o) => o.metric === 'sit_stand').reason, 'only 0 sit/stand moves yesterday, usually 42'); // median 41.5
});

test('deskAnomalies: a counter reset or a missing day gives no value; today is ignored', () => {
  const rows = history('d1', calm(14), Array(14).fill(0));
  rows[13].sit_stand_total = 3; // desk restarted
  assert.equal(deskAnomalies(rows, TODAY).length, 0);
  const withToday = [...history('d1', calm(14), Array(14).fill(0)), { desk_id: 'd1', day: TODAY, sit_stand_total: 9999, activations_total: 9999, error_count: 99 }];
  assert.equal(deskAnomalies(withToday, TODAY).length, 0);
  const gap = history('d1', calm(14), Array(14).fill(0)).filter((r) => r.day !== dayN(2));
  assert.ok(!deskAnomalies(gap, TODAY).some((o) => o.metric === 'sit_stand' && o.value > 50));
});

test('isStuck: not there within |dist| / 32 s + 5 s', () => {
  assert.equal(isStuck(700, 1020, 14, 900), false); // 320 mm = 10 s + 5 s
  assert.equal(isStuck(700, 1020, 15.5, 900), true);
  assert.equal(isStuck(700, 1020, 40, 1019), false); // arrived (within 2 mm)
  assert.equal(isStuck(1000, 1000, 6, 900), true); // no distance, only the 5 s
  assert.equal(isStuck(1000, 1000, 4, 900), false);
});

// wait() returns at once but moves the clock forward by the time asked for
function fakeClock() {
  let t = 0;
  return { now: () => t, wait: async (ms) => { t += ms; } };
}

test('stuck watch: flags a desk that missed the target, clears it when a later move arrives', async () => {
  let pos = 800;
  const watch = createStuckWatch(async () => pos, fakeClock());
  await watch.watch('aa:bb:cc:dd:ee:01', 700, 1000);
  assert.deepEqual(watch.list().map((s) => s.mac), ['aa:bb:cc:dd:ee:01']);
  pos = 1000;
  await watch.watch('aa:bb:cc:dd:ee:01', 800, 1000);
  assert.deepEqual(watch.list(), []);
  await watch.watch('aa:bb:cc:dd:ee:02', 700, 1000); // reads 1000: arrived
  assert.deepEqual(watch.list(), []);
});

test('stuck watch: a second move to the same desk cancels the first watch', async () => {
  let t = 0;
  const waits = [];
  const clock = { now: () => t, wait: (ms) => new Promise((resolve) => waits.push(() => { t += ms; resolve(); })) };
  let pos = 800; // desk is mid-way for A's check
  const watch = createStuckWatch(async () => pos, clock);
  const a = watch.watch('aa:bb:cc:dd:ee:01', 700, 1000);
  const b = watch.watch('aa:bb:cc:dd:ee:01', 800, 1000);
  t += 60_000; // far past A's budget
  waits[0](); // A wakes up first and sees the desk short of 1000
  await a;
  assert.deepEqual(watch.list(), []);
  pos = 1000;
  waits[1]();
  await b;
  assert.deepEqual(watch.list(), []);
});

// ===== route =====
const DB_URL = process.env.TEST_DATABASE_URL;
const SKIP = DB_URL ? false : 'TEST_DATABASE_URL is not set (needs a throwaway Postgres on localhost)';
const SCHEMA = 'anomalies_test';
const AUTH = 'anomalies_test_auth';
let db;
let admin;
let server;
let base;
const D1 = '11111111-1111-4111-8111-111111111111';
const D2 = '22222222-2222-4222-8222-222222222222';
const MAC1 = 'aa:bb:cc:dd:ee:01';

const listen = (app) => new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const appWith = (opts) => express().use('/api', maintenanceRouter(opts));

before(async () => {
  if (SKIP) return;
  const problem = testDbProblem(DB_URL);
  if (problem) throw new Error(`refusing to drop tables: ${problem}`);
  admin = new pg.Client({ connectionString: DB_URL });
  await admin.connect();
  await admin.query(`drop schema if exists ${SCHEMA} cascade; drop schema if exists ${AUTH} cascade; create schema ${SCHEMA}; create schema ${AUTH};
    create table ${AUTH}.users (id uuid primary key default gen_random_uuid());`);
  db = new pg.Pool({ connectionString: DB_URL, options: `-c search_path=${SCHEMA}`, max: 2 });
  await db.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8').replaceAll('auth.users', `${AUTH}.users`));
  await db.query(`insert into desks (desk_id, manufacturer, mac_address) values ($1, 'x', $2), ($3, 'x', 'aa:bb:cc:dd:ee:02')`, [D1, MAC1, D2]);
  const rows = [...history(D1, calm(14), [...Array(13).fill(1), 23]), ...history(D2, calm(14), Array(14).fill(1))];
  for (const r of rows)
    await db.query('insert into desk_usage_daily values ($1, $2, $3, $4, $5)', [r.desk_id, r.day, r.sit_stand_total, r.activations_total, r.error_count]);
});

after(async () => {
  server?.close();
  await admin?.query(`drop schema if exists ${SCHEMA} cascade; drop schema if exists ${AUTH} cascade`);
  await admin?.end();
  await db?.end();
});

test('GET /api/maintenance/anomalies: 404 unless the admin API is on', { skip: SKIP }, async () => {
  const s = await listen(appWith({ adminApi: false, db, stuck: createStuckWatch(async () => 0) }));
  const res = await fetch(`http://127.0.0.1:${s.address().port}/api/maintenance/anomalies`);
  s.close();
  assert.equal(res.status, 404);
});

test('GET /api/maintenance/anomalies: returns the flagged desk with its reason, plus live stuck desks', { skip: SKIP }, async () => {
  const stuck = createStuckWatch(async () => 800, fakeClock());
  server = await listen(appWith({ adminApi: true, db, stuck, now: () => Date.parse(`${TODAY}T12:00:00`) }));
  base = `http://127.0.0.1:${server.address().port}`;
  let body = await (await fetch(`${base}/api/maintenance/anomalies`)).json();
  assert.equal(body.length, 1);
  assert.deepEqual(
    [body[0].deskId, body[0].mac, body[0].metric, body[0].value, body[0].median, body[0].reason],
    [D1, MAC1, 'errors', 23, 1, '23 errors yesterday, usually 1'],
  );
  await stuck.watch(MAC1, 700, 1000);
  body = await (await fetch(`${base}/api/maintenance/anomalies`)).json();
  const s = body.find((b) => b.metric === 'stuck');
  assert.deepEqual([s.deskId, s.mac, s.reason], [D1, MAC1, 'Did not reach 1000 mm, stopped at 800 mm']);
});

test('GET /api/maintenance/anomalies: without the table only stuck flags are returned', { skip: SKIP }, async () => {
  await db.query('alter table desk_usage_daily rename to desk_usage_daily_x');
  try {
    const res = await fetch(`${base}/api/maintenance/anomalies`);
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).map((b) => b.metric), ['stuck']);
  } finally {
    await db.query('alter table desk_usage_daily_x rename to desk_usage_daily');
  }
});

test('snapshotUsage: one row per desk per day, a second run overwrites it, an unreachable desk is skipped', { skip: SKIP }, async () => {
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
});

// No database needed: a fake db with one desk and no usage rows, so only the stuck flag comes back.
test('GET /api/maintenance/anomalies: adds the simulator name, null when the lookup fails', async () => {
  const fakeDb = { query: async (sql) => ({ rows: sql.includes('from desks') ? [{ desk_id: D1, mac_address: MAC1 }] : [] }) };
  const stuck = createStuckWatch(async () => 800, fakeClock());
  await stuck.watch(MAC1, 700, 1000);
  await stuck.watch('aa:bb:cc:dd:ee:09', 700, 1000);
  const get = async (deskName) => {
    const s = await listen(appWith({ adminApi: true, db: fakeDb, stuck, deskName }));
    const res = await fetch(`http://127.0.0.1:${s.address().port}/api/maintenance/anomalies`);
    s.close();
    assert.equal(res.status, 200);
    return (await res.json()).map((f) => [f.mac, f.name]);
  };
  assert.deepEqual(await get(async (mac) => `DESK ${mac.slice(-2)}`), [[MAC1, 'DESK 01'], ['aa:bb:cc:dd:ee:09', 'DESK 09']]);
  assert.deepEqual(await get(async () => { throw new Error('simulator down'); }), [[MAC1, null], ['aa:bb:cc:dd:ee:09', null]]);
  assert.deepEqual(await get(() => { throw new Error('sync'); }), [[MAC1, null], ['aa:bb:cc:dd:ee:09', null]]);
});
