// Tests for the user admin endpoints (/api/users, /api/db/desks). Run with: npm test (in backend/)
// They need a REAL Postgres. Set TEST_DATABASE_URL to a throwaway database on localhost whose name ends
// in _test (create it first), e.g.
//   docker run -d --rm --name g3-test-pg -e POSTGRES_PASSWORD=x -e POSTGRES_DB=group3_test -p 127.0.0.1:55432:5432 postgres:16
//   TEST_DATABASE_URL=postgresql://postgres:x@127.0.0.1:55432/group3_test npm test
// Without it the database tests are skipped (CI starts its own Postgres); the gate, "no DATABASE_URL",
// "database down" and guard tests need no Postgres and always run. The database tests DROP and re-create the
// users/desks/presets/routines/health tables, so testDbProblem() (test/testDb.js) refuses anything that is not
// localhost with a database called *_test (an SSH tunnel to localhost can lead to production).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import pg from 'pg';
import { testDbProblem } from './testDb.js';
import { startFakeSupabase } from './fakeSupabase.js';

const DB_URL = process.env.TEST_DATABASE_URL;
const SKIP = DB_URL ? false : 'TEST_DATABASE_URL is not set (needs a throwaway Postgres on localhost)';
const dbTest = (name, fn) => test(name, { skip: SKIP }, fn);

const D1 = '11111111-1111-4111-8111-111111111111';
const D2 = '22222222-2222-4222-8222-222222222222';
const D3 = '33333333-3333-4333-8333-333333333333';
const MISSING = '99999999-9999-4999-8999-999999999999';

// reset() adds this admin and call() logs in as them.
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
let supabase;
let adminCookie;

let db; // test-side connection, for seeding and for checking what the API did to the tables
let api; // server with the admin API on
const children = [];

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

// Same idea as startApi in api.test.js: real server as a child process, waits until it listens.
async function startApi(env = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, ['src/server.js'], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      SIMULATOR_URL: 'http://127.0.0.1:1', // these tests never touch the simulator
      SIMULATOR_API_KEY: 'testkey123',
      DATABASE_URL: '',
      ENABLE_USER_ADMIN_API: '',
      SUPABASE_URL: supabase.url,
      SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  const server = { child, url: `http://127.0.0.1:${port}`, out: '' };
  child.stdout.on('data', (d) => (server.out += d));
  child.stderr.on('data', (d) => (server.out += d));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start within 5s:\n${server.out}`)), 5000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early (${code}):\n${server.out}`));
    });
    child.stdout.on('data', () => {
      if (server.out.includes('API listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  return server;
}

// Sends the admin's login cookie unless the test gives its own Cookie header (or cookie: '' for none).
const call = (path, options = {}, server = api) =>
  fetch(server.url + path, { ...options, headers: { cookie: adminCookie, ...options.headers } });
const send = (method, path, body, server = api) =>
  call(path, { method, headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }, server);
const patch = (id, body) => send('PATCH', `/api/users/${id}`, body);
const q = async (sql, params) => (await db.query(sql, params)).rows;
const deskOwner = async (id) => (await q('select user_id from desks where desk_id = $1', [id]))[0].user_id;

// Creates a user through the database (not the API) and returns its id.
async function addUser(name, email, role = 'worker', deskId = null) {
  const [{ user_id }] = await q(
    'insert into users (user_id, name, email, role, created_at) values (gen_random_uuid(), $1, $2, $3, now()) returning user_id',
    [name, email, role],
  );
  if (deskId) await q('update desks set user_id = $1 where desk_id = $2', [user_id, deskId]);
  return user_id;
}

async function reset() {
  await q('truncate routines, presets, health, desks, users cascade');
  await q(`insert into users (user_id, name, email, role) values ('${ADMIN}', 'Test Admin', 'admin@test.dk', 'admin')`);
  await q(`insert into desks (desk_id, user_id, manufacturer, last_height) values
    ('${D1}', null, 'Linak', 700), ('${D2}', null, 'Linak', 800), ('${D3}', null, 'Flexispot', 900)`);
}

before(async () => {
  // Started even without a database: the login tests below need no Postgres.
  supabase = await startFakeSupabase();
  adminCookie = supabase.loginCookie(ADMIN);
  if (SKIP) return;
  const problem = testDbProblem(DB_URL);
  if (problem) throw new Error(`refusing to drop tables: ${problem}`);
  db = new pg.Client({ connectionString: DB_URL });
  await db.connect();
  // Sensible definitions for a throwaway database. Production defaults are not known.
  await db.query(`
    drop table if exists routines, presets, health, desks, users cascade;
    create table users (user_id uuid primary key default gen_random_uuid(), name text, email text unique, role text, created_at timestamptz default now());
    create table desks (desk_id uuid primary key default gen_random_uuid(), user_id uuid references users, manufacturer text, mac_address text, last_height integer);
    create table presets (preset_id uuid primary key default gen_random_uuid(), user_id uuid references users, name text, height integer);
    create table routines (routine_id uuid primary key default gen_random_uuid(), user_id uuid references users, preset_id uuid references presets, name text);
    create table health (health_id uuid primary key default gen_random_uuid(), user_id uuid references users, note text);
  `);
  api = await startApi({ DATABASE_URL: DB_URL, ENABLE_USER_ADMIN_API: '1' });
});

after(async () => {
  await Promise.all(children.map((c) => (c.exitCode === null ? new Promise((r) => (c.once('exit', r), c.kill())) : null)));
  await db?.end();
  await supabase?.close();
});

// ===== Login and role (SCRUM-75) =====
// The 401 tests use a database that is down, so they run without Postgres.

const ADMIN_ROUTES = [['GET', '/api/users'], ['GET', '/api/db/desks'], ['PATCH', `/api/users/${MISSING}`], ['DELETE', `/api/users/${MISSING}`]];

test('admin routes: no login or a forged token is 401, and the database is never asked', async () => {
  const dead = await freePort();
  const server = await startApi({ ENABLE_USER_ADMIN_API: '1', DATABASE_URL: `postgresql://user:pw@127.0.0.1:${dead}/postgres` });
  const forged = supabase.loginCookie(ADMIN, { valid: false }); // looks right, but Supabase rejects it
  for (const cookie of ['', forged]) {
    for (const [method, path] of ADMIN_ROUTES) {
      const res = await call(path, { method, headers: { cookie } }, server);
      assert.equal(res.status, 401, `${method} ${path} with ${cookie ? 'forged token' : 'no login'}`);
      assert.deepEqual(await res.json(), { error: 'Unauthorized' });
    }
  }
  assert.ok(!/Users API error|Login lookup error/.test(server.out), 'the database was asked before the login was checked');
});

dbTest('admin routes: a worker or maintenance worker is 403 and changes nothing', async () => {
  await reset();
  const target = await addUser('Amy', 'amy@x.dk', 'worker');
  for (const role of ['worker', 'maintenance_worker']) {
    const id = await addUser(`Not admin ${role}`, `${role}@x.dk`, role);
    const cookie = supabase.loginCookie(id);
    for (const [method, path] of ADMIN_ROUTES) {
      const res = await call(path, { method, headers: { cookie } });
      assert.equal(res.status, 403, `${role}: ${method} ${path}`);
      assert.deepEqual(await res.json(), { error: 'Forbidden' });
    }
    // Trying to make themselves admin or delete somebody must not work either
    const self = await call(`/api/users/${id}`, {
      method: 'PATCH',
      headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'admin' }),
    });
    assert.equal(self.status, 403);
    assert.equal((await q('select role from users where user_id = $1', [id]))[0].role, role);
    assert.equal((await call(`/api/users/${target}`, { method: 'DELETE', headers: { cookie } })).status, 403);
  }
  assert.equal((await q('select * from users where user_id = $1', [target])).length, 1);
});

// ===== Patch =====

dbTest('PATCH desk_id: assign, move (old desk is freed) and unassign with null', async () => {
  await reset();
  const id = await addUser('Amy', 'amy@x.dk');
  assert.equal((await (await patch(id, { desk_id: D1 })).json()).desk_id, D1);
  assert.equal(await deskOwner(D1), id);

  const moved = await patch(id, { desk_id: D2 });
  assert.equal(moved.status, 200);
  assert.equal((await moved.json()).desk_id, D2);
  assert.equal(await deskOwner(D1), null);
  assert.equal(await deskOwner(D2), id);

  assert.equal((await (await patch(id, { desk_id: D2 })).json()).desk_id, D2); // same desk again is fine

  const freed = await patch(id, { desk_id: null });
  assert.equal(freed.status, 200);
  assert.equal((await freed.json()).desk_id, null);
  assert.equal(await deskOwner(D2), null);
  assert.equal((await patch(id, { desk_id: null })).status, 200); // already without a desk is fine
});
