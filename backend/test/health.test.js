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
import { getBounds, getIntervals, insertIntervals, purgeOlderThan } from '../src/repositories/presenceIntervals.js';
import { getArmStats } from '../src/repositories/reminderEvents.js';
import { makeDesk } from '../src/services/atDesk.js';
import { startFakeSupabase } from './fakeSupabase.js';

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
// as(id) logs in as that user, who must have a row in users
const ADMIN = 'adadadad-adad-4ada-8ada-adadadadadad';
let supabase;
const as = (id) => ({ cookie: supabase.loginCookie(id) });

let db;
let fake;
let fakeMm = 720; // what every fake desk reports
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
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), SIMULATOR_API_KEY: KEY, DATABASE_URL: '', ENABLE_USER_ADMIN_API: '', SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: 'test-key', ...env },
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
  supabase = await startFakeSupabase();
  fake = await new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ position_mm: fakeMm, speed_mms: 0, status: 'Normal' })); // every desk sits at 720 mm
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
  await db.query(`insert into ${AUTH}.users (id) values ($1), ($2), ($3)`, [USER_A, USER_B, ADMIN]);
  await db.query(`insert into users (user_id, name, email, role) values ($1, 'Amy', 'a@x.io', 'worker'), ($2, 'Bob', 'b@x.io', 'worker'), ($3, 'Ada', 'ad@x.io', 'admin')`, [USER_A, USER_B, ADMIN]);
  await db.query(`insert into desks (manufacturer, mac_address, user_id) values ('Linak', $1, $3), ('Linak', $2, $4)`, [MAC_A, MAC_B, USER_A, USER_B]);
  // Bob has been sitting for 50 minutes already
  await db.query(`insert into health (user_id, position, recorded_at) values ($1, 'sitting', now() - interval '50 minutes')`, [USER_B]);
});

after(async () => {
  await Promise.all(children.map((c) => (c.exitCode === null && c.signalCode === null ? new Promise((r) => (c.once('exit', r), c.kill())) : null)));
  fake?.close();
  fake?.closeAllConnections?.();
  await supabase?.close();
  await db?.query(`drop schema if exists ${SCHEMA} cascade; drop schema if exists ${AUTH} cascade`);
  await db?.end();
});

test('no database: 400 for a bad uuid, 401 without a login, 503 when logged in; the old health route still works', async () => {
  const url = await startApi({ SIMULATOR_URL: 'http://127.0.0.1:1' });
  assert.equal((await fetch(`${url}/api/health/nope`)).status, 400); // not a uuid: no login needed to be told so
  assert.equal((await fetch(`${url}/api/health/${USER_A}`)).status, 401);
  const res = await get(url, `/api/health/${USER_A}`, USER_A); // the login check itself needs the users table
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: 'Database not configured' });
  assert.equal((await fetch(`${url}/api/health`)).status, 503); // simulator is down: the existing check, unchanged
});

test('admin lists are off by default: /api/health/activity and GET /api/presence answer 404, with or without a database', async () => {
  const url = await startApi({ SIMULATOR_URL: 'http://127.0.0.1:1' });
  assert.equal((await fetch(`${url}/api/health/activity`)).status, 404);
  assert.equal((await fetch(`${url}/api/presence`)).status, 404);
  assert.equal((await post(url, { userId: USER_A }, undefined, null)).status, 401); // the heartbeat needs a login, not the admin switch
  const other = await startApi({ SIMULATOR_URL: 'http://127.0.0.1:1', ENABLE_USER_ADMIN_API: 'true' }); // exactly "1"
  assert.equal((await fetch(`${other}/api/presence`)).status, 404);
  const on = await startApi({ SIMULATOR_URL: 'http://127.0.0.1:1', ENABLE_USER_ADMIN_API: '1' });
  assert.equal((await fetch(`${on}/api/health/activity`)).status, 401); // switched on: admins only
  assert.equal((await fetch(`${on}/api/presence`)).status, 401);
  assert.equal((await fetch(`${on}/api/presence//`)).status, 404); // a doubled slash must not skip the admin rule
  assert.equal((await get(on, '/api/presence', ADMIN)).status, 503); // logged in, but no database to check the role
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

  const a = await (await get(url, `/api/health/${USER_A}`, USER_A)).json();
  assert.equal(a.position, 'sitting');
  assert.equal(a.reminder, null);
  assert.equal(typeof a.limitMinutes, 'number'); // sit limit, for the countdown
  assert.equal(a.deskId, MAC_A);
  assert.equal(a.standHeightMm, 1100);
  assert.equal(a.lastMovedAt, null); // the desk never moved since the backend started
  assert.equal(typeof a.today.sittingMinutes, 'number');

  // activity list: one row per desk, only the desk and when it last moved
  const activity = await (await get(url, '/api/health/activity', ADMIN)).json();
  assert.deepEqual(activity.map((r) => Object.keys(r).sort()), [['deskId', 'lastMovedMinutesAgo', 'manufacturer'], ['deskId', 'lastMovedMinutesAgo', 'manufacturer']]);
  assert.deepEqual(activity.map((r) => r.deskId).sort(), [MAC_A, MAC_B]);
  assert.ok(activity.every((r) => r.lastMovedMinutesAgo === null)); // fake desks never move

  const b = await (await get(url, `/api/health/${USER_B}`, USER_B)).json();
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
  const withRoutine = await (await get(url, `/api/health/${USER_B}`, USER_B)).json();
  assert.equal(withRoutine.reminder, null);
  assert.equal(withRoutine.limitMinutes, 90); // the routine's sit limit
  assert.equal(withRoutine.standHeightMm, 1050); // the routine's standing preset, 105 cm
  await db.query('delete from routines; delete from presets');

  // somebody else's status is not shown, not even to an admin; a person with no health rows yet gets position null
  assert.equal((await get(url, `/api/health/${USER_B}`, USER_A)).status, 403);
  assert.equal((await get(url, `/api/health/${USER_B}`, ADMIN)).status, 403);
  assert.deepEqual((await (await get(url, `/api/health/${ADMIN}`, ADMIN)).json()).position, null);
});

dbTest('simulator unreachable: the server stays up and the endpoint still answers from the database', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const url = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_POLL_MS: '100' });
  await new Promise((r) => setTimeout(r, 500)); // several failed polls
  const res = await fetch(`${url}/api/health/${USER_B}`, { headers: as(USER_B), signal: AbortSignal.timeout(3000) });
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
    const b = await (await get(url, `/api/health/${USER_B}`, USER_B)).json();
    assert.equal(b.minutesInPosition, 0);
  } finally {
    await db.query(`update health set recorded_at = now() - interval '50 minutes' where user_id = $1`, [USER_B]);
  }
});

// ===== presence heartbeat =====
// The heartbeat is sent by the person themselves, so by default it logs in as body.userId. user = null sends it without a login.
const loginFor = (body, user) => (user === undefined ? body?.userId : user);
const beatHeaders = (headers, user) => ({ ...headers, ...(typeof user === 'string' && user ? as(user) : {}) });
const post = (url, body, headers = { 'Content-Type': 'application/json' }, user = loginFor(body, undefined)) =>
  fetch(`${url}/api/presence/heartbeat`, { method: 'POST', headers: beatHeaders(headers, user), body: typeof body === 'string' ? body : JSON.stringify(body) });

test('presence heartbeat: 400 for a bad or missing uuid or broken JSON, 413 for a big body, 401 without a login', async () => {
  const url = await startApi({ SIMULATOR_URL: 'http://127.0.0.1:1', ENABLE_USER_ADMIN_API: '1' });
  // A body that can't name anybody is refused before the login check (no data is involved)
  assert.equal((await post(url, { userId: 'nope' })).status, 400);
  assert.equal((await post(url, {})).status, 400);
  assert.equal((await post(url, { userId: 42 })).status, 400);
  assert.equal((await post(url, '{ not json')).status, 400);
  assert.equal((await post(url, 'userId=1', { 'Content-Type': 'text/plain' })).status, 400);
  assert.equal((await post(url, { userId: USER_A, junk: 'x'.repeat(5000) })).status, 413);
  // A real id needs the person's login (204 is tested with the database, below)
  assert.equal((await post(url, { userId: USER_A }, undefined, null)).status, 401);
  assert.equal((await fetch(`${url}/api/presence`)).status, 401); // the admin list: admins only
});

const del = (url, body, headers = { 'Content-Type': 'application/json' }, user = loginFor(body, undefined)) =>
  fetch(`${url}/api/presence/heartbeat`, { method: 'DELETE', headers: beatHeaders(headers, user), body: typeof body === 'string' ? body : JSON.stringify(body) });

test('presence delete: 400 for a bad or missing uuid or broken JSON, 413 for a big body, 401 without a login', async () => {
  const url = await startApi({ SIMULATOR_URL: 'http://127.0.0.1:1' });
  assert.equal((await del(url, { userId: 'nope' })).status, 400);
  assert.equal((await del(url, {})).status, 400);
  assert.equal((await del(url, '{ not json')).status, 400);
  assert.equal((await del(url, { userId: USER_A, junk: 'x'.repeat(5000) })).status, 413);
  assert.equal((await del(url, { userId: USER_A }, undefined, null)).status, 401);
});

dbTest('presence heartbeat and delete: 204 for your own id, 403 for somebody else (also for an admin)', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const url = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_LOOP: '0' });
  const ok = await post(url, { userId: USER_A });
  assert.equal(ok.status, 204);
  assert.equal(await ok.text(), '');
  assert.equal((await post(url, { userId: USER_A.toUpperCase() }, undefined, USER_A)).status, 204); // case does not matter
  // nobody can report or erase somebody else's presence
  assert.equal((await post(url, { userId: USER_B }, undefined, USER_A)).status, 403);
  assert.equal((await post(url, { userId: USER_B }, undefined, ADMIN)).status, 403);
  assert.equal((await del(url, { userId: USER_A }, undefined, USER_B)).status, 403);
  const gone = await del(url, { userId: USER_A });
  assert.equal(gone.status, 204);
  assert.equal(await gone.text(), '');
  // logged in with Google but no HeightHub account
  assert.equal((await post(url, { userId: '12121212-1212-4121-8121-121212121212' })).status, 403);
});

dbTest('opting out removes the person: DELETE drops the entry at once, and an old heartbeat is not listed', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const url = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_LOOP: '0', ENABLE_USER_ADMIN_API: '1' });
  assert.equal((await post(url, { userId: USER_A })).status, 204);
  assert.equal((await (await get(url, '/api/presence', ADMIN)).json()).length, 1);
  assert.equal((await del(url, { userId: USER_A.toUpperCase() }, undefined, USER_A)).status, 204); // case does not matter
  assert.deepEqual(await (await get(url, '/api/presence', ADMIN)).json(), []);

  // retention: a heartbeat older than HEALTH_PRESENCE_STALE_MIN (here 0.02 min = 1.2 s) is not listed
  const short = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_LOOP: '0', ENABLE_USER_ADMIN_API: '1', HEALTH_PRESENCE_STALE_MIN: '0.02' });
  assert.equal((await post(short, { userId: USER_A })).status, 204);
  assert.equal((await (await get(short, '/api/presence', ADMIN)).json()).length, 1);
  await new Promise((r) => setTimeout(r, 1500));
  const stale = await (await get(short, '/api/presence', ADMIN)).json();
  assert.deepEqual(stale.map((r) => [r.name, r.desk]), [['Amy', 'away']]); // listed as away, not hidden
});

dbTest('presence heartbeat: state is active, idle or locked (default active), anything else is 400', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const url = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_LOOP: '0' }); // the login check needs the users table
  for (const state of ['active', 'idle', 'locked']) assert.equal((await post(url, { userId: USER_A, state })).status, 204);
  assert.equal((await post(url, { userId: USER_A })).status, 204); // old clients
  assert.equal((await post(url, { userId: USER_A, state: 'asleep' })).status, 400);
  assert.equal((await post(url, { userId: USER_A, state: 3 })).status, 400);
});

dbTest('GET /api/presence: one row per user who sent a heartbeat, with name, state, confidence and minutesAgo', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const url = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_LOOP: '0', ENABLE_USER_ADMIN_API: '1', PRESENCE_TICK_MS: '300' });
  const list = async () => (await get(url, '/api/presence', ADMIN)).json();
  assert.deepEqual(await list(), []); // nobody opted in, nobody is listed
  assert.equal((await post(url, { userId: USER_A, state: 'active' })).status, 204);
  assert.equal((await post(url, { userId: '99999999-9999-4999-8999-999999999999' })).status, 403); // not a user: can't even send one
  // only admins see the list of named people
  assert.equal((await get(url, '/api/presence', USER_A)).status, 403);
  assert.equal((await get(url, '/api/presence')).status, 401);
  const first = await list();
  assert.deepEqual(first, [{ name: 'Amy', state: 'uncertain', confidence: 0, minutesAgo: 0, desk: 'at_desk', deskId: MAC_A, atDeskMinutes: 0 }]); // before the first tick
  const rows = await until(async () => {
    const r = await list();
    return r[0]?.state === 'active' && r;
  });
  assert.deepEqual(Object.keys(rows[0]), ['name', 'state', 'confidence', 'minutesAgo', 'desk', 'deskId', 'atDeskMinutes']);
  assert.ok(rows[0].confidence >= 0.9);
  // no more heartbeats: uncertain after 4 silent ticks
  await until(async () => (await list())[0].state === 'uncertain', 4000);
});

dbTest('GET /api/health/activity: movement is shown also for a desk whose person does not share activity', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const url = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: `http://127.0.0.1:${fake.address().port}`, HEALTH_POLL_MS: '100', HEALTH_SETTLE_S: '0.5', ENABLE_USER_ADMIN_API: '1' });
  assert.equal((await get(url, '/api/health/activity', USER_A)).status, 403); // admins only
  const list = async () => new Map((await (await get(url, '/api/health/activity', ADMIN)).json()).map((r) => [r.deskId, r.lastMovedMinutesAgo]));
  await new Promise((r) => setTimeout(r, 800)); // a few polls at 720 first, so the next height counts as a move
  fakeMm = 1000; // both desks move
  try {
    assert.equal((await post(url, { userId: USER_A, state: 'active' })).status, 204); // Amy shares, Bob does not
    const seen = await until(async () => {
      const now = await list();
      return now.get(MAC_A) !== null && now.get(MAC_B) !== null && now; // the two desks are polled one after the other
    });
    assert.equal(seen.get(MAC_A), 0);
    assert.equal(seen.get(MAC_B), 0);
  } finally {
    fakeMm = 720;
    await db.query(`delete from health where position = 'standing'`); // the loop wrote a standing row for the moved desks
  }
});

dbTest('GET /api/health/:userId: lastMovedAt is shown also when the person does not share activity', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const url = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: `http://127.0.0.1:${fake.address().port}`, HEALTH_POLL_MS: '100', HEALTH_SETTLE_S: '0.5' });
  const moved = async (id) => (await (await get(url, `/api/health/${id}`, id)).json()).lastMovedMinutesAgo;
  await new Promise((r) => setTimeout(r, 800));
  fakeMm = 1000;
  try {
    assert.equal((await post(url, { userId: USER_A, state: 'active' })).status, 204); // Amy shares, Bob does not
    await until(async () => (await moved(USER_B)) === 0);
    assert.equal(await moved(USER_A), 0);
  } finally {
    fakeMm = 720;
    await db.query(`delete from health where position = 'standing'`);
  }
});

// ===== stats and heights =====
const USER_C = '33333333-3333-4333-8333-333333333333';
// user: who is logged in (null = nobody)
const get = (url, path, user = null) => fetch(`${url}${path}`, { headers: user ? as(user) : {} });

test('stats is 28-day history: 404 unless ENABLE_USER_ADMIN_API=1; heights are always there but need a login', async () => {
  const url = await startApi({ SIMULATOR_URL: 'http://127.0.0.1:1' });
  assert.equal((await get(url, `/api/stats/${USER_C}`)).status, 404);
  assert.equal((await get(url, '/api/stats/nope')).status, 404);
  assert.equal((await get(url, `/api/heights/${USER_C}`)).status, 401);
  assert.equal((await get(url, `/api/heights/${USER_C}`, USER_C)).status, 503); // logged in, only the database is missing
});

test('stats and heights without a database: 400 for a bad uuid, 401 without a login, 503 when logged in', async () => {
  const url = await startApi({ SIMULATOR_URL: 'http://127.0.0.1:1', ENABLE_USER_ADMIN_API: '1' });
  assert.equal((await get(url, '/api/stats/nope')).status, 400);
  assert.equal((await get(url, '/api/heights/nope')).status, 400);
  assert.equal((await get(url, `/api/stats/${USER_C}`)).status, 401);
  assert.equal((await get(url, `/api/stats/${USER_C}`, USER_C)).status, 503);
  assert.equal((await get(url, `/api/heights/${USER_C}`, USER_C)).status, 503);
});

dbTest('stats and heights: numbers for a user with rows yesterday, empty answers for a user with none', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const url = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_LOOP: '0', ENABLE_USER_ADMIN_API: '1' });
  await db.query(`insert into ${AUTH}.users (id) values ($1)`, [USER_C]);
  await db.query(`insert into users (user_id, name, email, role) values ($1, 'Cy', 'c@x.io', 'worker')`, [USER_C]);
  const y = (h, m = 0) => new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() - 1, h, m);
  const rows = [['sitting', y(9), 740], ['standing', y(10), 1100], ['sitting', y(11), 742], ['standing', y(11, 30), 1105], ['sitting', y(12), 745]];
  for (const [position, at, mm] of rows) await db.query('insert into health (user_id, position, recorded_at, height_mm) values ($1, $2, $3, $4)', [USER_C, position, at, mm]);

  // a bad days value is 400 (checked after the login: a real user id is involved)
  assert.equal((await get(url, `/api/stats/${USER_C}?days=5`, USER_C)).status, 400);
  assert.equal((await get(url, `/api/stats/${USER_C}?days=abc`, USER_C)).status, 400);
  // only Cy may read Cy's history and heights: not another worker, not an admin
  for (const path of [`/api/stats/${USER_C}`, `/api/heights/${USER_C}`]) {
    assert.equal((await get(url, path, USER_A)).status, 403, path);
    assert.equal((await get(url, path, ADMIN)).status, 403, path);
    assert.equal((await get(url, path)).status, 401, path);
  }

  const stats = await (await get(url, `/api/stats/${USER_C}`, USER_C)).json();
  assert.equal(stats.days.length, 7);
  assert.deepEqual(stats.days.at(-2), { day: stats.days.at(-2).day, sittingMin: 60 + 30 + 180, standingMin: 90, transitions: 4, goalMet: false });
  assert.equal(stats.days.at(-1).transitions, 0);
  assert.equal(stats.goalMin, 115); // baseline 90 * 1.15 + 10
  assert.deepEqual(stats.recommendation, { goalMin: 115, sitBoutMin: 45, baselineMin: 90, reason: 'You stood 90 min a day on average last week. Aim for 115 today.' });
  assert.equal(stats.streak, 0);
  assert.equal(stats.rhythm.length, 11);
  assert.equal((await (await get(url, `/api/stats/${USER_C}?days=28`, USER_C)).json()).days.length, 28);

  const heights = await (await get(url, `/api/heights/${USER_C}`, USER_C)).json();
  assert.ok(Math.abs(heights.sit.mm - 742) <= 5);
  assert.equal(heights.sit.n, 3);
  assert.equal(heights.stand, null); // 2 samples
  assert.equal(heights.previousMm, 1105); // the newest recorded height is 745 (sitting), the last one far from it is 1105

  const none = await (await get(url, `/api/stats/${USER_A}`, USER_A)).json();
  assert.equal(none.goalMin, 120);
  assert.equal(none.recommendation.baselineMin, null);
  assert.deepEqual(await (await get(url, `/api/heights/${USER_A}`, USER_A)).json(), { sit: null, stand: null, previousMm: null });
  await db.query('delete from users where user_id = $1', [USER_C]);
});

dbTest('health reminder: with no routine the sit limit follows the person own sitting bouts once there is data', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const url = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_LOOP: '0' });
  const D = '44444444-4444-4444-8444-444444444444';
  await db.query(`insert into ${AUTH}.users (id) values ($1)`, [D]);
  await db.query(`insert into users (user_id, name, email, role) values ($1, 'Di', 'd@x.io', 'worker')`, [D]);
  const ago = (days, h) => new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() - days, h);
  // two past days with 25 min sit bouts and 40 min stands: limit = median 25 * 0.8 = 20 min
  for (const d of [3, 2]) for (const [pos, h, m] of [['sitting', 9, 0], ['standing', 9, 25], ['sitting', 10, 5], ['standing', 10, 30], ['sitting', 11, 10], ['standing', 11, 35], ['sitting', 12, 15]])
    await db.query('insert into health (user_id, position, recorded_at) values ($1, $2, $3)', [D, pos, new Date(ago(d, h).getTime() + m * 60_000)]);
  await db.query(`insert into health (user_id, position, recorded_at) values ($1, 'sitting', now() - interval '25 minutes')`, [D]);
  const body = await (await get(url, `/api/health/${D}`, D)).json();
  assert.equal(body.reminder?.limitMinutes, 20);
  assert.equal(body.reminder?.source, 'personal');
  // the limit is cached for 10 min per user: more data does not change it at once
  for (const d of [4, 5, 6, 7, 8]) for (const [pos, h, m] of [['sitting', 9, 0], ['standing', 10, 0], ['sitting', 11, 0], ['standing', 12, 0]])
    await db.query('insert into health (user_id, position, recorded_at) values ($1, $2, $3)', [D, pos, new Date(ago(d, h).getTime() + m * 60_000)]);
  assert.equal((await (await get(url, `/api/health/${D}`, D)).json()).reminder?.limitMinutes, 20);
  await db.query('delete from users where user_id = $1', [D]);
});

dbTest('health reminder: a gap in polling is a break, the at-desk clock restarts and the reminder goes quiet', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  // 0.02 min = 1.2 s stands in for the 10 min break
  const url = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_LOOP: '0', HEALTH_BREAK_MIN: '0.02' });
  const E = '55555555-5555-4555-8555-555555555555';
  await db.query(`insert into ${AUTH}.users (id) values ($1)`, [E]);
  await db.query(`insert into users (user_id, name, email, role) values ($1, 'Eve', 'e@x.io', 'worker')`, [E]);
  await db.query(`insert into health (user_id, position, recorded_at) values ($1, 'sitting', now() - interval '60 minutes')`, [E]);
  const poll = async () => (await get(url, `/api/health/${E}`, E)).json();
  const first = await poll(); // first poll since start: no break assumed
  assert.equal(first.reminder?.action, 'stand');
  assert.ok(first.atDeskMinutes >= 60);
  await new Promise((r) => setTimeout(r, 600));
  assert.ok((await poll()).reminder, 'a short gap is not a break');
  await new Promise((r) => setTimeout(r, 1500));
  const after = await poll(); // the person was away
  assert.equal(after.reminder, null);
  assert.equal(after.atDeskMinutes, 0);
  assert.ok(after.minutesInPosition >= 60); // desk height history is unchanged
  assert.equal(after.limitMinutes, 45);
  await db.query('delete from users where user_id = $1', [E]);
});

dbTest('at desk end to end: heartbeats are written in a batch, a stored break resets the clock, a short absence only pauses it', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const url = await startApi({ DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_LOOP: '0', ENABLE_USER_ADMIN_API: '1', PRESENCE_FLUSH_MS: '300' });
  const F = '66666666-6666-4666-8666-666666666666';
  await db.query(`insert into ${AUTH}.users (id) values ($1)`, [F]);
  await db.query(`insert into users (user_id, name, email, role) values ($1, 'Fay', 'f@x.io', 'worker')`, [F]);
  // 1. a heartbeat, then sharing off: the closed interval lands in the table in one batch
  assert.equal((await post(url, { userId: F, state: 'active' })).status, 204);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await del(url, { userId: F })).status, 204);
  await until(async () => (await db.query('select 1 from presence_intervals where user_id = $1', [F])).rowCount === 1);
  await db.query('delete from presence_intervals where user_id = $1', [F]);
  // 2. sitting for 70 min; at the desk 25 min, then 30 min away (a break), then 15 min (the last 2 s are the heartbeat below)
  await db.query(`insert into health (user_id, position, recorded_at) values ($1, 'sitting', now() - interval '70 minutes')`, [F]);
  await db.query(
    `insert into presence_intervals (user_id, started_at, ended_at) values
       ($1, now() - interval '70 minutes', now() - interval '45 minutes'), ($1, now() - interval '15 minutes', now() - interval '1 minute')`,
    [F],
  );
  assert.equal((await post(url, { userId: F, state: 'active' })).status, 204); // the person is at the desk now
  const poll = async () => (await get(url, `/api/health/${F}`, F)).json();
  const a = await poll();
  assert.equal(a.reminder, null); // 45 min since the position changed, but only about 15 min since the break
  assert.ok(a.atDeskMinutes >= 14 && a.atDeskMinutes <= 16, `atDeskMinutes ${a.atDeskMinutes}`);
  assert.ok(a.minutesInPosition >= 70);
  // 3. a 5 min absence pauses the clock: 25 at the desk, 5 away, 40 at the desk = 65, over the limit
  await db.query('delete from presence_intervals where user_id = $1', [F]);
  await db.query(
    `insert into presence_intervals (user_id, started_at, ended_at) values
       ($1, now() - interval '70 minutes', now() - interval '45 minutes'), ($1, now() - interval '40 minutes', now() - interval '1 minute')`,
    [F],
  );
  const b = await poll();
  assert.equal(b.reminder?.action, 'stand');
  assert.ok(b.atDeskMinutes >= 63 && b.atDeskMinutes <= 65, `atDeskMinutes ${b.atDeskMinutes}`);
  // 4. the admin list says at desk and the minutes at desk today
  const list = await (await get(url, '/api/presence', ADMIN)).json();
  assert.deepEqual(list.map((r) => [r.name, r.desk]), [['Fay', 'at_desk']]);
  assert.ok(list[0].atDeskMinutes >= 60);
  await db.query('delete from users where user_id = $1', [F]);
});

const mkUser = async (id, name) => {
  await db.query(`insert into ${AUTH}.users (id) values ($1)`, [id]);
  await db.query(`insert into users (user_id, name, email, role) values ($1, $2, $3, 'worker')`, [id, name, `${name}@x.io`]);
};

dbTest('at desk: raw before the earliest interval ever, raw when not sharing, no reminder until the first beat after a restart', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const env = { DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_LOOP: '0', ENABLE_USER_ADMIN_API: '1' };
  const H = '88888888-8888-4888-8888-888888888888';
  await mkUser(H, 'Hal');
  await db.query(`insert into health (user_id, position, recorded_at) values ($1, 'sitting', now() - interval '70 minutes')`, [H]);
  await db.query(`insert into presence_intervals (user_id, started_at, ended_at) values ($1, now() - interval '2 days', now() - interval '2 days' + interval '1 hour')`, [H]);
  const url = await startApi(env);
  const today = async () => (await (await get(url, `/api/health/${H}`, H)).json()).today;
  // not sharing (no heartbeat): the old rule, all 70 min count
  assert.ok((await today()).sittingMinutes >= 68);
  // sharing: no interval since 2 days ago, so the 70 min before the first beat are away time, not raw
  assert.equal((await post(url, { userId: H, state: 'active' })).status, 204);
  assert.ok((await today()).sittingMinutes <= 2, 'before the first interval ever must not count raw');
  // opting out: back to counting everything
  assert.equal((await del(url, { userId: H })).status, 204);
  assert.ok((await today()).sittingMinutes >= 68, 'opted out counts raw, not zero');
  // restart (a fresh server) with an interval that ended 1 min ago: no reminder until the first beat
  await db.query('delete from presence_intervals where user_id = $1', [H]);
  await db.query(`insert into presence_intervals (user_id, started_at, ended_at) values ($1, now() - interval '70 minutes', now() - interval '1 minute')`, [H]);
  const fresh = await startApi(env);
  assert.equal((await (await get(fresh, `/api/health/${H}`, H)).json()).reminder, null);
  // control: the same person with nothing stored lately gets the reminder (70 min over the 45 min limit)
  await db.query('delete from presence_intervals where user_id = $1', [H]);
  const other = await startApi(env);
  assert.equal((await (await get(other, `/api/health/${H}`, H)).json()).reminder?.action, 'stand');
  await db.query('delete from users where user_id = $1', [H]);
});

dbTest('SIGTERM writes the open interval, and a flush checkpoints it before the person has gone', async () => {
  const dbUrl = `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`;
  const env = { DATABASE_URL: dbUrl, SIMULATOR_URL: 'http://127.0.0.1:1', HEALTH_LOOP: '0', ENABLE_USER_ADMIN_API: '1' };
  const K = '99999999-9999-4999-8999-999999999999';
  await mkUser(K, 'Kim');
  // a checkpoint on every flush: the open interval is in the table while the person is still there
  const url = await startApi({ ...env, PRESENCE_FLUSH_MS: '200' });
  assert.equal((await post(url, { userId: K, state: 'active' })).status, 204);
  await new Promise((r) => setTimeout(r, 100));
  await until(async () => (await db.query('select 1 from presence_intervals where user_id = $1', [K])).rowCount === 1);
  const first = (await db.query('select started_at, ended_at from presence_intervals where user_id = $1', [K])).rows[0];
  await until(async () => new Date((await db.query('select ended_at from presence_intervals where user_id = $1', [K])).rows[0].ended_at) > new Date(first.ended_at));
  assert.equal((await db.query('select count(*)::int as n from presence_intervals where user_id = $1', [K])).rows[0].n, 1); // same row, later end
  const first200 = children.at(-1);
  const gone = new Promise((r) => first200.once('exit', r));
  first200.kill('SIGKILL'); // no signal handler runs: the checkpoint is all that is left
  await gone;
  assert.equal((await db.query('select 1 from presence_intervals where user_id = $1', [K])).rowCount, 1);
  await db.query('delete from presence_intervals where user_id = $1', [K]);
  // a flush every hour: only the signal writes it
  const child2 = await startApi({ ...env, PRESENCE_FLUSH_MS: '3600000' });
  const child = children.at(-1);
  assert.equal((await post(child2, { userId: K, state: 'active' })).status, 204);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await db.query('select 1 from presence_intervals where user_id = $1', [K])).rowCount, 0);
  const exited = new Promise((r) => child.once('exit', r));
  child.kill('SIGTERM');
  await exited;
  assert.equal((await db.query('select 1 from presence_intervals where user_id = $1', [K])).rowCount, 1);
  await db.query('delete from users where user_id = $1', [K]);
});

dbTest('presence intervals: a later write of the same start extends it, and the retention keeps 90 days', async () => {
  const L = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  await mkUser(L, 'Lee');
  const t = Date.now();
  await insertIntervals([{ userId: L, a: t - 600_000, b: t - 300_000 }], db);
  await insertIntervals([{ userId: L, a: t - 600_000, b: t - 120_000 }, { userId: L, a: t - 600_000, b: t - 200_000 }], db); // a duplicate start in one batch is fine
  await insertIntervals([{ userId: L, a: t - 600_000, b: t - 400_000 }], db); // an earlier end never shortens it
  const stored = await getIntervals(L, t - 3_600_000, t, db);
  assert.deepEqual(stored, [{ a: t - 600_000, b: t - 120_000 }]);
  const day = 86_400_000;
  await insertIntervals([{ userId: L, a: t - 100 * day, b: t - 100 * day + 60_000 }], db);
  assert.equal(await purgeOlderThan(90, db), 1);
  assert.equal((await getBounds(L, db)).first, t - 600_000);
  await db.query('delete from users where user_id = $1', [L]);
});

dbTest('adaptive reward ignores away time: a reminder whose 10 min were spent away is not learned from, one at the desk is a loss', async () => {
  const G = '77777777-7777-4777-8777-777777777777';
  await db.query(`insert into ${AUTH}.users (id) values ($1)`, [G]);
  await db.query(`insert into users (user_id, name, email, role) values ($1, 'Gus', 'g@x.io', 'worker')`, [G]);
  const fired = (h) => new Date(Date.now() - h * 3_600_000);
  await db.query('insert into reminder_events (user_id, fired_at, arm_min) values ($1, $2, 30), ($1, $3, 30)', [G, fired(5), fired(3)]); // none stood up
  const hour = 3_600_000;
  // at the desk from 6 h ago to 4 h ago and from 3.1 h ago to 2 h ago: the first reminder (5 h ago) at the desk, the second (3 h ago) too
  const desk = makeDesk([{ a: Date.now() - 6 * hour, b: Date.now() - 4 * hour }, { a: Date.now() - 3.1 * hour, b: Date.now() - 2 * hour }]);
  assert.deepEqual(await getArmStats(G, { desk }, db), { resolved: 2, arms: { 30: { wins: 0, losses: 2 } } });
  await db.query('update reminder_events set stood_within_10 = null, resolved = false where user_id = $1', [G]);
  // away at the second reminder: nobody was there to stand up, so it does not count
  const gap = makeDesk([{ a: Date.now() - 6 * hour, b: Date.now() - 4 * hour }, { a: Date.now() - 2.9 * hour, b: Date.now() - 2 * hour }]);
  assert.deepEqual(await getArmStats(G, { desk: gap }, db), { resolved: 1, arms: { 30: { wins: 0, losses: 1 } } });
  assert.equal((await db.query('select count(*)::int as n from reminder_events where user_id = $1 and stood_within_10 is null', [G])).rows[0].n, 1);
  // a null result is final: asking again with the person at the desk does not turn it into a loss
  assert.deepEqual(await getArmStats(G, { desk }, db), { resolved: 1, arms: { 30: { wins: 0, losses: 1 } } });
  // loadDesk is asked once, from the oldest pending event (so a desk window that is too short cannot misjudge it)
  await db.query('update reminder_events set stood_within_10 = null, resolved = false where user_id = $1', [G]);
  let asked = [];
  await getArmStats(G, { loadDesk: async (from) => (asked.push(from), desk) }, db);
  assert.equal(asked.length, 1);
  assert.ok(Math.abs(asked[0] - fired(5).getTime()) < 5000);
  await db.query('update reminder_events set stood_within_10 = null, resolved = false where user_id = $1', [G]);
  assert.deepEqual(await getArmStats(G, {}, db), { resolved: 2, arms: { 30: { wins: 0, losses: 2 } } }); // without at-desk data: the old rule
  await db.query('delete from users where user_id = $1', [G]);
});
