// Tests for GET /api/health/:userId and the monitor loop inside the real server.
// The database tests need a throwaway Postgres on localhost (TEST_DATABASE_URL, see the top of users.test.js)
// and are skipped without it. They work in their own schema (health_test), so they can run next to the other
// database tests. The "no database" tests always run.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { testDbProblem } from './testDb.js';

const DB_URL = process.env.TEST_DATABASE_URL;
const SKIP = DB_URL ? false : 'TEST_DATABASE_URL is not set (needs a throwaway Postgres on localhost)';
const dbTest = (name, fn) => test(name, { skip: SKIP }, fn);
const SCHEMA = 'health_test';
const AUTH = 'health_test_auth'; // own copy of auth.users: repositories.test.js truncates the shared one
const KEY = 'testkey123';
const MAC_A = 'cd:fb:1a:53:fb:e6';
const MAC_B = 'ee:62:5b:b8:73:1d';
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const MIN = 60_000;

let db;
let fake;
const children = [];

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

async function startApi(env) {
  const port = await freePort();
  const child = spawn(process.execPath, ['src/server.js'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), SIMULATOR_API_KEY: KEY, DATABASE_URL: '', ENABLE_USER_ADMIN_API: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start:\n${out}`)), 5000);
    child.on('exit', (code) => reject(new Error(`server exited early (${code}):\n${out}`)));
    child.stdout.on('data', () => out.includes('API listening') && (clearTimeout(timer), resolve()));
  });
  return `http://127.0.0.1:${port}`;
}

const until = async (fn, ms = 5000) => {
  for (const start = Date.now(); Date.now() - start < ms; ) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
};

before(async () => {
  fake = await new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ position_mm: 720, speed_mms: 0, status: 'Normal' })); // every desk sits at 720 mm
    });
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
  if (SKIP) return;
  const problem = testDbProblem(DB_URL);
  if (problem) throw new Error(`refusing to drop tables: ${problem}`);
  const admin = new pg.Client({ connectionString: DB_URL });
  await admin.connect();
  await admin.query(`drop schema if exists ${SCHEMA} cascade; drop schema if exists ${AUTH} cascade; create schema ${SCHEMA}; create schema ${AUTH};
    create table ${AUTH}.users (id uuid primary key default gen_random_uuid());`);
  await admin.end();
  db = new pg.Pool({ connectionString: DB_URL, options: `-c search_path=${SCHEMA}`, max: 2 });
  await db.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8').replaceAll('auth.users', `${AUTH}.users`));
  await db.query(`insert into ${AUTH}.users (id) values ($1), ($2)`, [USER_A, USER_B]);
  await db.query(`insert into users (user_id, name, email, role) values ($1, 'Amy', 'a@x.io', 'worker'), ($2, 'Bob', 'b@x.io', 'worker')`, [USER_A, USER_B]);
  await db.query(`insert into desks (manufacturer, mac_address, user_id) values ('Linak', $1, $3), ('Linak', $2, $4)`, [MAC_A, MAC_B, USER_A, USER_B]);
  // Bob has been sitting for 50 minutes already
  await db.query(`insert into health (user_id, position, recorded_at) values ($1, 'sitting', now() - interval '50 minutes')`, [USER_B]);
});

after(async () => {
  await Promise.all(children.map((c) => (c.exitCode === null ? new Promise((r) => (c.once('exit', r), c.kill())) : null)));
  fake?.close();
  fake?.closeAllConnections?.();
  await db?.query(`drop schema if exists ${SCHEMA} cascade; drop schema if exists ${AUTH} cascade`);
  await db?.end();
});

test('no database: 400 for a bad uuid, 503 for a good one, the old health route still works', async () => {
  const url = await startApi({ SIMULATOR_URL: 'http://127.0.0.1:1' });
  assert.equal((await fetch(`${url}/api/health/nope`)).status, 400);
  const res = await fetch(`${url}/api/health/${USER_A}`);
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: 'Database not configured' });
  assert.equal((await fetch(`${url}/api/health`)).status, 503); // simulator is down: the existing check, unchanged
});

test('admin lists are off by default: /api/health/activity and GET /api/presence answer 404, with or without a database', async () => {
  const url = await startApi({ SIMULATOR_URL: 'http://127.0.0.1:1' });
  assert.equal((await fetch(`${url}/api/health/activity`)).status, 404);
  assert.equal((await fetch(`${url}/api/presence`)).status, 404);
  assert.equal((await post(url, { userId: USER_A })).status, 204); // the heartbeat itself is not an admin route
  const other = await startApi({ SIMULATOR_URL: 'http://127.0.0.1:1', ENABLE_USER_ADMIN_API: 'true' }); // exactly "1"
  assert.equal((await fetch(`${other}/api/presence`)).status, 404);
  const on = await startApi({ SIMULATOR_URL: 'http://127.0.0.1:1', ENABLE_USER_ADMIN_API: '1' });
  assert.equal((await fetch(`${on}/api/health/activity`)).status, 503); // switched on, no database
  assert.equal((await fetch(`${on}/api/presence`)).status, 503);
});

dbTest('the loop writes the first period and the endpoint reports it, reminder due for a long sit', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const url = await startApi({
    DATABASE_URL: dbUrl,
    SIMULATOR_URL: `http://127.0.0.1:${fake.address().port}`,
    HEALTH_POLL_MS: '100',
    HEALTH_SETTLE_S: '0.5',
    ENABLE_USER_ADMIN_API: '1',
  });
  // Amy had no rows: the loop saw 720 mm for half a second and wrote one 'sitting' row
  const row = await until(async () => (await db.query('select * from health where user_id = $1', [USER_A])).rows[0]);
  assert.equal(row.position, 'sitting');
  // Bob already had a row: nothing new is written for the same position
  assert.equal((await db.query('select count(*)::int as n from health where user_id = $1', [USER_B])).rows[0].n, 1);

  const a = await (await fetch(`${url}/api/health/${USER_A}`)).json();
  assert.equal(a.position, 'sitting');
  assert.equal(a.reminder, null);
  assert.equal(a.deskId, MAC_A);
  assert.equal(a.standHeightMm, 1100);
  assert.equal(a.lastMovedAt, null); // the desk never moved since the backend started
  assert.equal(typeof a.today.sittingMinutes, 'number');

  // activity list: one row per desk, only the desk and when it last moved
  const activity = await (await fetch(`${url}/api/health/activity`)).json();
  assert.deepEqual(activity.map((r) => Object.keys(r).sort()), [['deskId', 'lastMovedMinutesAgo', 'manufacturer'], ['deskId', 'lastMovedMinutesAgo', 'manufacturer']]);
  assert.deepEqual(activity.map((r) => r.deskId).sort(), [MAC_A, MAC_B]);
  assert.ok(activity.every((r) => r.lastMovedMinutesAgo === null)); // fake desks never move

  const b = await (await fetch(`${url}/api/health/${USER_B}`)).json();
  assert.equal(b.reminder.action, 'stand');
  assert.equal(b.reminder.source, 'default');
  assert.ok(b.minutesInPosition >= 50 && b.minutesInPosition < 52, `minutesInPosition ${b.minutesInPosition}`);
  assert.ok(b.today.sittingMinutes >= 0);

  // an active routine with a longer limit silences the reminder
  const { rows } = await db.query(`insert into presets (user_id, position_name, value) values ($1, 'Stand', 105) returning preset_id`, [USER_B]);
  await db.query(
    `insert into routines (user_id, routine_name, sit_minutes, stand_minutes, standing_preset_id, is_active) values ($1, 'long', 90, 10, $2, true)`,
    [USER_B, rows[0].preset_id],
  );
  const withRoutine = await (await fetch(`${url}/api/health/${USER_B}`)).json();
  assert.equal(withRoutine.reminder, null);
  assert.equal(withRoutine.standHeightMm, 1050); // the routine's standing preset, 105 cm
  await db.query('delete from routines; delete from presets');

  assert.deepEqual((await (await fetch(`${url}/api/health/99999999-9999-4999-8999-999999999999`)).json()).position, null);
});

dbTest('simulator unreachable: the server stays up and the endpoint still answers from the database', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const url = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_POLL_MS: '100' });
  await new Promise((r) => setTimeout(r, 500)); // several failed polls
  const res = await fetch(`${url}/api/health/${USER_B}`, { signal: AbortSignal.timeout(3000) });
  assert.equal(res.status, 200);
  const b = await res.json();
  assert.equal(b.position, 'sitting');
  assert.equal(b.lastMovedAt, null);
});

dbTest('a health row stamped in the future never gives negative minutes', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const url = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_LOOP: '0' });
  await db.query(`update health set recorded_at = now() + interval '10 minutes' where user_id = $1`, [USER_B]);
  try {
    const b = await (await fetch(`${url}/api/health/${USER_B}`)).json();
    assert.equal(b.minutesInPosition, 0);
  } finally {
    await db.query(`update health set recorded_at = now() - interval '50 minutes' where user_id = $1`, [USER_B]);
  }
});

// ===== presence heartbeat =====
const post = (url, body, headers = { 'Content-Type': 'application/json' }) =>
  fetch(`${url}/api/presence/heartbeat`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('presence heartbeat: 204 for a uuid, 400 for a bad or missing one or broken JSON, 413 for a big body; GET needs the database', async () => {
  const url = await startApi({ SIMULATOR_URL: 'http://127.0.0.1:1', ENABLE_USER_ADMIN_API: '1' });
  const ok = await post(url, { userId: USER_A });
  assert.equal(ok.status, 204);
  assert.equal(await ok.text(), '');
  assert.equal((await post(url, { userId: 'nope' })).status, 400);
  assert.equal((await post(url, {})).status, 400);
  assert.equal((await post(url, { userId: 42 })).status, 400);
  assert.equal((await post(url, '{ not json')).status, 400);
  assert.equal((await post(url, 'userId=1', { 'Content-Type': 'text/plain' })).status, 400);
  assert.equal((await post(url, { userId: USER_A, junk: 'x'.repeat(5000) })).status, 413);
  assert.equal((await fetch(`${url}/api/presence`)).status, 503); // no database: names cannot be looked up
});

const del = (url, body, headers = { 'Content-Type': 'application/json' }) =>
  fetch(`${url}/api/presence/heartbeat`, { method: 'DELETE', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('presence delete: 204 for a uuid (known or not), 400 for a bad or missing one or broken JSON, 413 for a big body', async () => {
  const url = await startApi({ SIMULATOR_URL: 'http://127.0.0.1:1' });
  const ok = await del(url, { userId: USER_A });
  assert.equal(ok.status, 204);
  assert.equal(await ok.text(), '');
  assert.equal((await del(url, { userId: 'nope' })).status, 400);
  assert.equal((await del(url, {})).status, 400);
  assert.equal((await del(url, '{ not json')).status, 400);
  assert.equal((await del(url, { userId: USER_A, junk: 'x'.repeat(5000) })).status, 413);
});

dbTest('opting out removes the person: DELETE drops the entry at once, and an old heartbeat is not listed', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const url = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_LOOP: '0', ENABLE_USER_ADMIN_API: '1' });
  assert.equal((await post(url, { userId: USER_A })).status, 204);
  assert.equal((await (await fetch(`${url}/api/presence`)).json()).length, 1);
  assert.equal((await del(url, { userId: USER_A.toUpperCase() })).status, 204); // case does not matter
  assert.deepEqual(await (await fetch(`${url}/api/presence`)).json(), []);

  // retention: a heartbeat older than HEALTH_PRESENCE_STALE_MIN (here 0.02 min = 1.2 s) is not listed
  const short = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_LOOP: '0', ENABLE_USER_ADMIN_API: '1', HEALTH_PRESENCE_STALE_MIN: '0.02' });
  assert.equal((await post(short, { userId: USER_A })).status, 204);
  assert.equal((await (await fetch(`${short}/api/presence`)).json()).length, 1);
  await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual(await (await fetch(`${short}/api/presence`)).json(), []);
});

dbTest('GET /api/presence: one row per user who sent a heartbeat, with name, status, source and minutesAgo', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const url = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_LOOP: '0', ENABLE_USER_ADMIN_API: '1' });
  assert.deepEqual(await (await fetch(`${url}/api/presence`)).json(), []); // nobody opted in, nobody is listed
  assert.equal((await post(url, { userId: USER_A })).status, 204);
  assert.equal((await post(url, { userId: '99999999-9999-4999-8999-999999999999' })).status, 204); // not a user: not listed
  const rows = await (await fetch(`${url}/api/presence`)).json();
  assert.deepEqual(rows, [{ name: 'Amy', status: 'active', source: 'app', minutesAgo: 0 }]);
});
