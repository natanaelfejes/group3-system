// The stuck watch (services/stuckWatch.js) and GET /api/maintenance/anomalies.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { testDbProblem } from './testDb.js';
import { createStuckWatch, isStuck } from '../src/services/stuckWatch.js';
import { maintenanceRouter } from '../src/routes/maintenance.js';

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

const DB_URL = process.env.TEST_DATABASE_URL;
const SKIP = DB_URL ? false : 'TEST_DATABASE_URL is not set (needs a throwaway Postgres on localhost)';
const SCHEMA = 'stuck_test';
const AUTH = 'stuck_test_auth';
let db;
let admin;
let server;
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

test('GET /api/maintenance/anomalies: lists the desks that stopped short of their target', { skip: SKIP }, async () => {
  const stuck = createStuckWatch(async () => 800, fakeClock());
  server = await listen(appWith({ adminApi: true, db, stuck }));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await (await fetch(`${base}/api/maintenance/anomalies`)).json(), []);
  await stuck.watch(MAC1, 700, 1000);
  const body = await (await fetch(`${base}/api/maintenance/anomalies`)).json();
  assert.deepEqual(body, [{ deskId: D1, mac: MAC1, metric: 'stuck', reason: 'Did not reach 1000 mm, stopped at 800 mm', name: null }]);
});

// No database needed: a fake db with one desk.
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
