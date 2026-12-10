// Tests for the user admin endpoints (/api/users, /api/db/desks). Run with: npm test (in backend/)
// They need a REAL Postgres. Set TEST_DATABASE_URL to a throwaway database on localhost whose name ends
// in _test (create it first), e.g.
//   docker run -d --rm --name g3-test-pg -e POSTGRES_PASSWORD=x -e POSTGRES_DB=group3_test -p 127.0.0.1:55432:5432 postgres:16
//   TEST_DATABASE_URL=postgresql://postgres:x@127.0.0.1:55432/group3_test npm test
// Without it the database tests are skipped (CI has no Postgres); the gate, "no DATABASE_URL",
// "database down" and guard tests need no Postgres and always run. The database tests DROP and re-create the
// users/desks/presets/routines/health tables, so testDbProblem() (test/testDb.js) refuses anything that is not
// localhost with a database called *_test (an SSH tunnel to localhost can lead to production).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { testDbProblem } from './testDb.js';
import { runCases } from './cases.js';
import * as users from '../src/repositories/users.js';
import * as routines from '../src/repositories/routines.js';
import * as presets from '../src/repositories/presets.js';

const DB_URL = process.env.TEST_DATABASE_URL;
const SKIP = DB_URL ? false : 'TEST_DATABASE_URL is not set (needs a throwaway Postgres on localhost)';
const dbTest = (name, fn) => test(name, { skip: SKIP }, fn);

const D1 = '11111111-1111-4111-8111-111111111111';
const D2 = '22222222-2222-4222-8222-222222222222';
const D3 = '33333333-3333-4333-8333-333333333333';
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_C = '33333333-3333-4333-8333-333333333333';
const routine = (userId, name) => ({ user_id: userId, routine_name: name, sit_minutes: 45, stand_minutes: 15 });
const MISSING = '99999999-9999-4999-8999-999999999999';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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

const call = (path, options, server = api) => fetch(server.url + path, options);
const send = (method, path, body, server = api) =>
  call(path, { method, headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }, server);
const post = (body) => send('POST', '/api/users', body);
const patch = (id, body) => send('PATCH', `/api/users/${id}`, body);
const del = (id) => call(`/api/users/${id}`, { method: 'DELETE' });
// Helpers for the no-database cases that came from health.test.js and reminderData.test.js: they take a bare url.
const urlApi = async (env) => (await startApi(env)).url;
const U = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const getAt = (url, path) => fetch(`${url}${path}`);
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const postAt = (url, body, headers = JSON_HEADERS) =>
  fetch(`${url}/api/presence/heartbeat`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
const delAt = (url, body) => fetch(url, { method: 'DELETE', headers: JSON_HEADERS, body: body === undefined ? undefined : JSON.stringify(body) });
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
  await q(`insert into desks (desk_id, user_id, manufacturer, last_height) values
    ('${D1}', null, 'Linak', 700), ('${D2}', null, 'Linak', 800), ('${D3}', null, 'Flexispot', 900)`);
}

before(async () => {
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
});

// ===== The guard around the DROP TABLEs =====

test("The test database guard accepts only a localhost database ending in _test.", () => runCases([
  ['guard accepts only localhost with a *_test database', () => {
    assert.equal(testDbProblem('postgresql://u:p@localhost:5432/group3_test'), null);
    assert.equal(testDbProblem('postgresql://u:p@127.0.0.1:55432/group3_test'), null);
    assert.equal(testDbProblem('postgresql://u:p@[::1]:5432/x_test'), null);
  }],
  ['guard refuses other hosts, host tricks and databases not ending in _test', () => {
    for (const url of [
      'postgresql://x@localhost/group3_test?host=db.evil.com', // pg connects to db.evil.com
      'postgresql://x@localhost/group3_test?host=/var/run/postgresql',
      'postgresql://u:p@localhost.evil.com:5432/group3_test',
      'postgresql://127.0.0.1@evil.com/group3_test',
      'postgresql://u:p@db.example.com:5432/group3_test',
      'postgresql://u:p@localhost:5432/postgres', // a tunnel to production
      'postgresql://u:p@localhost:5432/group3_test_prod',
      'postgresql://u:p@localhost:5432/',
      'not a url',
    ]) {
      assert.ok(testDbProblem(url), `should refuse ${url}`);
    }
  }],
]));

// ===== The gate =====

// ===== Reading =====

dbTest("With the gate on, GET /api/users and /api/db/desks return the right shape and order, and unknown /api URLs stay 404.", () => runCases([
  ['gate on does not break other /api URLs: unknown one is still 404', async () => {
    assert.equal((await call('/api/nope')).status, 404);
  }],
  ['GET /api/users: shape, desk_id, ordered by name', async () => {
    await reset();
    const zed = await addUser('Zed', 'zed@x.dk', 'admin');
    const amy = await addUser('Amy', 'amy@x.dk', 'maintenance_worker', D2);
    const res = await call('/api/users');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.map((u) => u.name), ['Amy', 'Zed']);
    assert.deepEqual(Object.keys(body[0]).sort(), ['created_at', 'desk_id', 'email', 'name', 'role', 'user_id']);
    assert.deepEqual([body[0].user_id, body[0].desk_id, body[0].role], [amy, D2, 'maintenance_worker']);
    assert.deepEqual([body[1].user_id, body[1].desk_id], [zed, null]);
    assert.ok(!Number.isNaN(Date.parse(body[0].created_at)));
  }],
  ['GET /api/db/desks: shape and owner', async () => {
    await reset();
    const u = await addUser('Amy', 'amy@x.dk', 'worker', D1);
    const body = await (await call('/api/db/desks')).json();
    assert.equal(body.length, 3);
    assert.deepEqual(Object.keys(body[0]).sort(), ['desk_id', 'mac_address', 'manufacturer', 'user_id']);
    assert.deepEqual(body.find((d) => d.desk_id === D1), { desk_id: D1, manufacturer: 'Linak', user_id: u, mac_address: null });
    assert.equal(body.find((d) => d.desk_id === D3).user_id, null);
  }],
]));

// ===== Create =====

dbTest("POST /api/users stores a valid user and rejects bad, duplicate or conflicting input with 400, 409 or 422, storing nothing.", () => runCases([
  ['POST creates a user (201), trims the name, assigns the desk', async () => {
    await reset();
    const res = await post({ name: '  Amy Jensen ', email: 'amy@x.dk', role: 'worker', desk_id: D1 });
    assert.equal(res.status, 201);
    const u = await res.json();
    assert.match(u.user_id, UUID);
    assert.deepEqual([u.name, u.email, u.role, u.desk_id], ['Amy Jensen', 'amy@x.dk', 'worker', D1]);
    assert.ok(!Number.isNaN(Date.parse(u.created_at)));
    assert.equal(await deskOwner(D1), u.user_id);
  }],
  ['POST with desk_id null is the same as no desk (201)', async () => {
    await reset();
    const res = await post({ name: 'Amy', email: 'amy@x.dk', role: 'worker', desk_id: null });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).desk_id, null);
  }],
  ['POST without a desk gives desk_id null', async () => {
    await reset();
    const res = await post({ name: 'Amy', email: 'amy@x.dk', role: 'admin' });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).desk_id, null);
  }],
  ['POST: duplicate email in a different case is 409, only one row stays', async () => {
    await reset();
    assert.equal((await post({ name: 'Amy', email: 'Amy@X.dk', role: 'worker' })).status, 201);
    const res = await post({ name: 'Other', email: 'aMY@x.DK', role: 'worker' });
    assert.equal(res.status, 409);
    assert.ok((await res.json()).error);
    assert.equal((await q('select * from users')).length, 1);
  }],
  ['POST: a taken desk is 409 and no user is created; a missing desk is 422', async () => {
    await reset();
    await addUser('Amy', 'amy@x.dk', 'worker', D1);
    assert.equal((await post({ name: 'Bob', email: 'bob@x.dk', role: 'worker', desk_id: D1 })).status, 409);
    assert.equal((await post({ name: 'Bob', email: 'bob@x.dk', role: 'worker', desk_id: MISSING })).status, 422);
    assert.equal((await q('select * from users')).length, 1);
  }],
  ['POST: bad name, email, role or desk_id is 400 and nothing is stored', async () => {
    await reset();
    const ok = { name: 'Amy', email: 'amy@x.dk', role: 'worker' };
    const bad = [
      { ...ok, name: '' },
      { ...ok, name: '   ' },
      { ...ok, name: 'x'.repeat(101) },
      { ...ok, name: 5 },
      { ...ok, email: 'nope' },
      { ...ok, email: 'a b@x.dk' },
      { ...ok, email: `${'a'.repeat(250)}@x.dk` },
      { ...ok, email: undefined },
      { ...ok, role: 'boss' },
      { ...ok, role: 'Admin' },
      { ...ok, role: undefined },
      { ...ok, desk_id: 'not-a-uuid' },
      [],
    ];
    for (const body of bad) assert.equal((await post(body)).status, 400, JSON.stringify(body));
    assert.equal((await post('{"name":')).status, 400); // broken JSON
    assert.equal((await q('select * from users')).length, 0);
    // name of exactly 100 characters is fine
    assert.equal((await post({ ...ok, name: 'x'.repeat(100) })).status, 201);
  }],
  ['POST with an UPPERCASE desk_id works and assigns the desk', async () => {
    await reset();
    const res = await post({ name: 'Amy', email: 'amy@x.dk', role: 'worker', desk_id: D1.toUpperCase() });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).desk_id, D1);
    assert.equal(await deskOwner(D1), (await q('select user_id from users'))[0].user_id);
  }],
  ['POST without a JSON content type is 400', async () => {
    await reset();
    const res = await call('/api/users', { method: 'POST', body: JSON.stringify({ name: 'Amy', email: 'amy@x.dk', role: 'worker' }) });
    assert.equal(res.status, 400);
    assert.ok((await res.json()).error);
    assert.equal((await q('select * from users')).length, 0);
  }],
  ['SQL-injection-looking name and email are stored literally', async () => {
    await reset();
    const name = "Robert'); DROP TABLE users;--";
    const email = "x'||(select/**/1)--@evil.dk"; // no spaces: an email can't have any
    const res = await post({ name, email, role: 'worker' });
    assert.equal(res.status, 201);
    const u = await res.json();
    assert.deepEqual([u.name, u.email], [name, email]);
    const [row] = await q('select name, email from users where user_id = $1', [u.user_id]);
    assert.deepEqual(row, { name, email });
    assert.equal((await call('/api/users')).status, 200); // the table is still there
  }],
]));

// ===== Patch =====

dbTest("PATCH changes role and desk, frees the old desk, and refuses someone else's desk with 409 without changing anything.", () => runCases([
  ['PATCH role', async () => {
    await reset();
    const id = await addUser('Amy', 'amy@x.dk', 'worker');
    const res = await patch(id, { role: 'maintenance_worker' });
    assert.equal(res.status, 200);
    const u = await res.json();
    assert.deepEqual([u.user_id, u.role, u.name, u.desk_id], [id, 'maintenance_worker', 'Amy', null]);
    assert.equal((await q('select role from users where user_id = $1', [id]))[0].role, 'maintenance_worker');
  }],
  ['PATCH desk_id: assign, move (old desk is freed) and unassign with null', async () => {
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
  }],
  ['PATCH role and desk_id together', async () => {
    await reset();
    const id = await addUser('Amy', 'amy@x.dk');
    const u = await (await patch(id, { role: 'admin', desk_id: D3 })).json();
    assert.deepEqual([u.role, u.desk_id], ['admin', D3]);
  }],
  ['PATCH: desk of somebody else is 409 and nothing changes (the old desk is kept)', async () => {
    await reset();
    await addUser('Bob', 'bob@x.dk', 'worker', D2);
    const id = await addUser('Amy', 'amy@x.dk', 'worker', D1);
    const res = await patch(id, { role: 'admin', desk_id: D2 });
    assert.equal(res.status, 409);
    assert.equal(await deskOwner(D1), id);
    assert.equal((await q('select role from users where user_id = $1', [id]))[0].role, 'worker');
  }],
  ['PATCH: 404 for a missing user, 422 for a missing desk, 400 for bad bodies and ids', async () => {
    await reset();
    const id = await addUser('Amy', 'amy@x.dk', 'worker', D1);
    assert.equal((await patch(MISSING, { role: 'admin' })).status, 404);
    assert.equal((await patch(id, { desk_id: MISSING })).status, 422);
    assert.equal(await deskOwner(D1), id); // the failed move did not free the old desk
    for (const body of [{}, { role: 'boss' }, { role: null }, { desk_id: 'x' }, { desk_id: 5 }, { name: 'New' }, { role: 'admin', email: 'a@b.dk' }, []]) {
      assert.equal((await patch(id, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await patch('not-a-uuid', { role: 'admin' })).status, 400);
    const noType = await call(`/api/users/${id}`, { method: 'PATCH', body: '{"role":"admin"}' });
    assert.equal(noType.status, 400);
  }],
]));

// ===== Delete =====

// ===== Two requests at the same time =====
// Each race is repeated a few times, because without the locks it only goes wrong some of the time.
const ROUNDS = 8;
const statuses = (responses) => responses.map((r) => r.status).sort();

dbTest("Two requests at the same time for the same unique thing give exactly one winner.", () => runCases([
  ['race: two POSTs with the same email (different letter case) give one 201 and one 409', async () => {
    // the test table has a unique index on email, but only on the exact text: just the advisory lock stops Amy@ and amy@
    for (let i = 0; i < ROUNDS; i++) {
      await reset();
      const res = await Promise.all([
        post({ name: 'A', email: 'Amy@x.dk', role: 'worker' }),
        post({ name: 'B', email: 'amy@X.dk', role: 'worker' }),
      ]);
      assert.deepEqual(statuses(res), [201, 409], `round ${i}`);
      assert.equal((await q('select * from users')).length, 1, `round ${i}`);
    }
  }],
  ['race: two POSTs for different users with the same free desk give one 201 and one 409', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      await reset();
      const res = await Promise.all([
        post({ name: 'A', email: 'a@x.dk', role: 'worker', desk_id: D1 }),
        post({ name: 'B', email: 'b@x.dk', role: 'worker', desk_id: D1 }),
      ]);
      assert.deepEqual(statuses(res), [201, 409], `round ${i}`);
      assert.equal((await q('select * from users')).length, 1, `round ${i}`);
    }
  }],
  ['race: two PATCHes moving different users to the same free desk give one 200 and one 409', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      await reset();
      const a = await addUser('A', 'a@x.dk');
      const b = await addUser('B', 'b@x.dk');
      const res = await Promise.all([patch(a, { desk_id: D1 }), patch(b, { desk_id: D1 })]);
      assert.deepEqual(statuses(res), [200, 409], `round ${i}`);
      const owner = await deskOwner(D1);
      assert.equal((await q('select count(*)::int as n from desks where user_id = $1 or user_id = $2', [a, b]))[0].n, 1, `round ${i}`);
      assert.ok(owner === a || owner === b);
    }
  }],
  ['routines: switching at the same time for one user leaves exactly one active', async () => {
    // own schema from schema.sql: the table definitions in before() are cut down and have no routine columns or unique index
    const S = 'users_race_test';
    const A = 'users_race_test_auth';
    await db.query(`drop schema if exists ${S} cascade; drop schema if exists ${A} cascade; create schema ${S}; create schema ${A};
      create table ${A}.users (id uuid primary key default gen_random_uuid());`);
    const pool = new pg.Pool({ connectionString: DB_URL, options: `-c search_path=${S}`, max: 4 });
    try {
      await pool.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8').replaceAll('auth.users', `${A}.users`));
      const { rows } = await pool.query(`insert into ${A}.users default values returning id`);
      await pool.query(`insert into users (user_id, name, email, role) values ($1, 'Amy', 'amy@x.dk', 'worker')`, [rows[0].id]);
      const list = await Promise.all(['A', 'B', 'C'].map((n) => routines.createRoutine(routine(rows[0].id, n), pool)));
      await Promise.all(list.map((r) => routines.setActiveRoutine(r.routine_id, pool)));
      const active = (await routines.getRoutinesByUser(rows[0].id, pool)).filter((r) => r.is_active);
      assert.equal(active.length, 1);
    } finally {
      await pool.end();
      await db.query(`drop schema if exists ${S} cascade; drop schema if exists ${A} cascade`);
    }
  }],
]));

dbTest("DELETE removes a user with everything they own, frees the desk, and rolls back fully on a failure halfway.", () => runCases([
  ['DELETE: 204, desk is freed, presets/routines/health of that user are gone, others stay', async () => {
    await reset();
    const id = await addUser('Amy', 'amy@x.dk', 'worker', D1);
    const other = await addUser('Bob', 'bob@x.dk', 'worker', D2);
    for (const owner of [id, other]) {
      const [{ preset_id }] = await q('insert into presets (user_id, name, height) values ($1, $2, 1000) returning preset_id', [owner, 'p']);
      await q('insert into routines (user_id, preset_id, name) values ($1, $2, $3)', [owner, preset_id, 'r']);
      await q('insert into health (user_id, note) values ($1, $2)', [owner, 'h']);
    }
    const res = await del(id);
    assert.equal(res.status, 204);
    assert.equal(await res.text(), '');
    assert.equal(await deskOwner(D1), null);
    assert.equal((await q('select * from users where user_id = $1', [id])).length, 0);
    for (const table of ['presets', 'routines', 'health']) {
      const rows = await q(`select user_id from ${table}`);
      assert.deepEqual(rows.map((r) => r.user_id), [other], table);
    }
    assert.equal(await deskOwner(D2), other);
  }],
  ['DELETE: 404 for a missing user (twice in a row), 400 for a bad uuid', async () => {
    await reset();
    const id = await addUser('Amy', 'amy@x.dk');
    assert.equal((await del(id)).status, 204);
    assert.equal((await del(id)).status, 404);
    assert.equal((await del(MISSING)).status, 404);
    assert.equal((await del('nope')).status, 400);
    assert.equal((await del(`${id}x`)).status, 400);
  }],
  ['a failure in the middle rolls everything back (DELETE with a table that blocks it)', async () => {
    await reset();
    const id = await addUser('Amy', 'amy@x.dk', 'worker', D1);
    // a second table pointing at users without ON DELETE: the final "delete from users" fails
    await q('create table extra_blocker (user_id uuid references users)');
    await q('insert into extra_blocker values ($1)', [id]);
    try {
      const res = await del(id);
      assert.equal(res.status, 500);
      assert.equal((await res.json()).error, 'Internal server error'); // no SQL in the answer
      assert.equal(await deskOwner(D1), id); // the desk is still assigned: rolled back
      assert.equal((await q('select * from users where user_id = $1', [id])).length, 1);
    } finally {
      await q('drop table extra_blocker');
    }
  }],
]));

// ===== Database problems =====

test("Without a database, routes check input first (400), then answer 503, and gated routes stay 404.", () => runCases([
  ['gate off (default): /api/users and /api/db/desks are the normal JSON 404, even with a database', async () => {
    // DATABASE_URL points nowhere: if the routes were mounted we would get 503, not 404
    const dead = await freePort();
    const off = await startApi({ DATABASE_URL: `postgresql://user:pw@127.0.0.1:${dead}/postgres` });
    for (const [method, path] of [['GET', '/api/users'], ['GET', '/api/db/desks'], ['DELETE', `/api/users/${MISSING}`]]) {
      const res = await call(path, { method }, off);
      assert.equal(res.status, 404, `${method} ${path}`);
      assert.deepEqual(await res.json(), { error: 'Not found' });
    }
    const res = await send('POST', '/api/users', { name: 'A', email: 'a@x.dk', role: 'admin' }, off);
    assert.equal(res.status, 404);
    // ENABLE_USER_ADMIN_API must be exactly "1"
    const other = await startApi({ ENABLE_USER_ADMIN_API: 'true' });
    assert.equal((await call('/api/users', {}, other)).status, 404);
  }],
  ['no DATABASE_URL is 503 "Database not configured"', async () => {
    const server = await startApi({ ENABLE_USER_ADMIN_API: '1' });
    for (const [method, path] of [['GET', '/api/users'], ['GET', '/api/db/desks'], ['DELETE', `/api/users/${MISSING}`]]) {
      const res = await call(path, { method }, server);
      assert.equal(res.status, 503, `${method} ${path}`);
      assert.deepEqual(await res.json(), { error: 'Database not configured' });
    }
    assert.equal((await send('POST', '/api/users', { name: 'A', email: 'a@x.dk', role: 'admin' }, server)).status, 503);
    assert.equal((await call('/api/nope', {}, server)).status, 404); // other /api URLs still 404
  }],
  ['no database: 400 for a bad uuid, 503 for a good one, the old health route still works', async () => {
    const url = await urlApi({ SIMULATOR_URL: 'http://127.0.0.1:1' });
    assert.equal((await fetch(`${url}/api/health/nope`)).status, 400);
    const res = await fetch(`${url}/api/health/${USER_A}`);
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: 'Database not configured' });
    assert.equal((await fetch(`${url}/api/health`)).status, 503); // simulator is down: the existing check, unchanged
  }],
  ['admin lists are off by default: /api/health/activity and GET /api/presence answer 404, with or without a database', async () => {
    const url = await urlApi({ SIMULATOR_URL: 'http://127.0.0.1:1' });
    assert.equal((await fetch(`${url}/api/health/activity`)).status, 404);
    assert.equal((await fetch(`${url}/api/presence`)).status, 404);
    assert.equal((await postAt(url, { userId: USER_A })).status, 204); // the heartbeat itself is not an admin route
    const other = await urlApi({ SIMULATOR_URL: 'http://127.0.0.1:1', ENABLE_USER_ADMIN_API: 'true' }); // exactly "1"
    assert.equal((await fetch(`${other}/api/presence`)).status, 404);
    const on = await urlApi({ SIMULATOR_URL: 'http://127.0.0.1:1', ENABLE_USER_ADMIN_API: '1' });
    assert.equal((await fetch(`${on}/api/health/activity`)).status, 503); // switched on, no database
    assert.equal((await fetch(`${on}/api/presence`)).status, 503);
  }],
  ['stats is 28-day history: 404 unless ENABLE_USER_ADMIN_API=1, heights stay open', async () => {
    const url = await urlApi({ SIMULATOR_URL: 'http://127.0.0.1:1' });
    assert.equal((await getAt(url, `/api/stats/${USER_C}`)).status, 404);
    assert.equal((await getAt(url, '/api/stats/nope')).status, 404);
    assert.equal((await getAt(url, `/api/heights/${USER_C}`)).status, 503); // mounted, only the database is missing
  }],
  ['stats and heights: 400 for a bad uuid or days, 503 without a database', async () => {
    const url = await urlApi({ SIMULATOR_URL: 'http://127.0.0.1:1', ENABLE_USER_ADMIN_API: '1' });
    assert.equal((await getAt(url, '/api/stats/nope')).status, 400);
    assert.equal((await getAt(url, '/api/heights/nope')).status, 400);
    assert.equal((await getAt(url, `/api/stats/${USER_C}?days=5`)).status, 400);
    assert.equal((await getAt(url, `/api/stats/${USER_C}?days=abc`)).status, 400);
    assert.equal((await getAt(url, `/api/stats/${USER_C}`)).status, 503);
    assert.equal((await getAt(url, `/api/stats/${USER_C}?days=28`)).status, 503);
    assert.equal((await getAt(url, `/api/heights/${USER_C}`)).status, 503);
  }],
  ['gated off: export and delete answer 404 without ENABLE_USER_ADMIN_API=1 (exactly "1")', async () => {
    for (const flag of ['', 'true']) {
      const url = await urlApi({ ENABLE_USER_ADMIN_API: flag });
      assert.equal((await fetch(`${url}/api/users/${U(1)}/export`)).status, 404);
      assert.equal((await delAt(`${url}/api/users/${U(1)}/data`, { confirm: 'DELETE' })).status, 404);
    }
  }],
  ['switched on without a database: bad uuid 400, missing confirm 400, otherwise 503', async () => {
    const url = await urlApi({ ENABLE_USER_ADMIN_API: '1' });
    assert.equal((await fetch(`${url}/api/users/nope/export`)).status, 400);
    assert.equal((await delAt(`${url}/api/users/nope/data`, { confirm: 'DELETE' })).status, 400);
    assert.equal((await delAt(`${url}/api/users/${U(1)}/data`)).status, 400);
    assert.equal((await fetch(`${url}/api/users/${U(1)}/export`)).status, 503);
    assert.equal((await delAt(`${url}/api/users/${U(1)}/data`, { confirm: 'DELETE' })).status, 503);
  }],
  ['HEAD export answers 204 without a database, 400 for a bad uuid, 404 when gated off', async () => {
    const url = await urlApi({ ENABLE_USER_ADMIN_API: '1' });
    const head = (u, id) => fetch(`${u}/api/users/${id}/export`, { method: 'HEAD' });
    assert.equal((await head(url, U(1))).status, 204);
    assert.equal((await head(url, 'nope')).status, 400);
    assert.equal((await head(await urlApi({}), U(1))).status, 404);
  }],
  ['without DATABASE_URL the functions say the database is not configured', async () => {
    await assert.rejects(users.getAllUsers(), /Database not configured/);
    await assert.rejects(presets.createPreset({ user_id: MISSING, position_name: 'Sit', value: 70 }), /Database not configured/);
  }, true],
], { skipDb: !!process.env.DATABASE_URL })); // the last case only means something without a database, so it is skipped when one is set

