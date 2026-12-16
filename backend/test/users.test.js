// localhost with a database called *_test (an SSH tunnel to localhost can lead to production).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import express from 'express';
import { spawn } from 'node:child_process';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { testDbProblem } from './testDb.js';
import { startFakeSupabase } from './fakeSupabase.js';
import { runCases } from './cases.js';
import { loadUser, requireRole, requireSelf, requireSelfInBody } from '../src/middleware/roles.js';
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

const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_USERS = `select * from users where user_id <> '${ADMIN}'`;
let supabase;
let adminCookie;
const routine = (userId, name) => ({ user_id: userId, routine_name: name, sit_minutes: 45, stand_minutes: 15 });
const MISSING = '99999999-9999-4999-8999-999999999999';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let db;
let api;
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

const call = (path, options = {}, server = api) =>
  fetch(server.url + path, { ...options, headers: { cookie: adminCookie, ...options.headers } });
const send = (method, path, body, server = api) =>
  call(path, { method, headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }, server);
const post = (body) => send('POST', '/api/users', body);
const patch = (id, body) => send('PATCH', `/api/users/${id}`, body);
const del = (id) => call(`/api/users/${id}`, { method: 'DELETE' });
const asUser = (id) => (id ? { cookie: supabase.loginCookie(id) } : {});
const getAs = (url, path, user = null) => fetch(`${url}${path}`, { headers: asUser(user) });
const delAs = (url, body, user = null) =>
  fetch(url, { method: 'DELETE', headers: { 'Content-Type': 'application/json', ...asUser(user) }, body: body === undefined ? undefined : JSON.stringify(body) });
const urlApi = async (env) => (await startApi(env)).url;
const U = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const getAt = (url, path) => fetch(`${url}${path}`);
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const postAt = (url, body, headers = JSON_HEADERS) =>
  fetch(`${url}/api/presence/heartbeat`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
const delAt = (url, body) => fetch(url, { method: 'DELETE', headers: JSON_HEADERS, body: body === undefined ? undefined : JSON.stringify(body) });
const q = async (sql, params) => (await db.query(sql, params)).rows;
const deskOwner = async (id) => (await q('select user_id from desks where desk_id = $1', [id]))[0].user_id;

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
  await new Promise((resolve) => (rolesApp ? rolesApp.close(resolve) : resolve()));
});


test("The test database guard accepts only a localhost database ending in _test.", () => runCases([
  ['guard accepts only localhost with a *_test database', () => {
    assert.equal(testDbProblem('postgresql://u:p@localhost:5432/group3_test'), null);
    assert.equal(testDbProblem('postgresql://u:p@127.0.0.1:55432/group3_test'), null);
    assert.equal(testDbProblem('postgresql://u:p@[::1]:5432/x_test'), null);
  }],
  ['guard refuses other hosts, host tricks and databases not ending in _test', () => {
    for (const url of [
      'postgresql://x@localhost/group3_test?host=db.evil.com',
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


const ADMIN_ROUTES = [['GET', '/api/users'], ['GET', '/api/db/desks'], ['POST', '/api/users'], ['PATCH', `/api/users/${MISSING}`], ['DELETE', `/api/users/${MISSING}`]];


dbTest("The admin routes keep their shape and refuse non-admins, and the presets and routines API serves only its owner.", () => runCases([
  ['gate on does not break other /api URLs: unknown one is still 404', async () => {
    assert.equal((await call('/api/nope')).status, 404);
  }],
  ['GET /api/users: shape, desk_id, ordered by name', async () => {
    await reset();
    const zed = await addUser('Zed', 'zed@x.dk', 'admin');
    const amy = await addUser('Amy', 'amy@x.dk', 'maintenance_worker', D2);
    const res = await call('/api/users');
    assert.equal(res.status, 200);
    const body = (await res.json()).filter((u) => u.user_id !== ADMIN);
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
  ['admin routes: a worker or maintenance worker is 403 and changes nothing', async () => {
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
  }],
  ['admin routes: logged in with Google but not in the users table is 403', async () => {
    await reset();
    const cookie = supabase.loginCookie(MISSING);
    const res = await call('/api/users', { headers: { cookie } });
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'No HeightHub account for this login' });
  }],
  ['admin routes: an admin who is demoted loses access on the next request', async () => {
    await reset();
    assert.equal((await call('/api/users')).status, 200);
    await q('update users set role = $1 where user_id = $2', ['worker', ADMIN]);
    assert.equal((await call('/api/users')).status, 403);
  }],
  ['presets and routines API: create, list, update, activate, delete, only for the logged-in owner', async () => {
    // own schema from schema.sql with its own fake Supabase, because the email fallback needs email and provider in the token
    const SCHEMA = 'presets_test';
    const AUTH = 'presets_test_auth';
    const USER_A = '11111111-1111-4111-8111-111111111111';
    const USER_B = '22222222-2222-4222-8222-222222222222';
    const USER_C = '33333333-3333-4333-8333-333333333333';
    const ADMIN_MADE = '44444444-4444-4444-8444-444444444444';
    const NEW_SUB = '55555555-5555-4555-8555-555555555555';
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const sessionCookie = (who) => {
      const claims = typeof who === 'string' ? { sub: who } : who;
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const token = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ ...claims, exp, role: 'authenticated' })}.c2ln`; // signature 'sig', never checked by the fake
      const session = { access_token: token, refresh_token: 'r', expires_in: 3600, expires_at: exp, token_type: 'bearer', user: { id: claims.sub } };
      return `sb-127-auth-token=base64-${b64(session)}`;
    };
    await db.query(`drop schema if exists ${SCHEMA} cascade; drop schema if exists ${AUTH} cascade; create schema ${SCHEMA}; create schema ${AUTH};
      create table ${AUTH}.users (id uuid primary key default gen_random_uuid());`);
    const pool = new pg.Pool({ connectionString: DB_URL, options: `-c search_path=${SCHEMA}`, max: 2 });
    let fake;
    let server;
    try {
      await pool.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8').replaceAll('auth.users', `${AUTH}.users`));
      await pool.query(`insert into ${AUTH}.users (id) values ($1), ($2), ($3), ($4)`, [USER_A, USER_B, USER_C, ADMIN_MADE]);
      await pool.query(`insert into users (user_id, name, email, role) values ($1, 'Amy', 'a@x.io', 'worker'), ($2, 'Bob', 'b@x.io', 'worker'),
        ($3, 'Cat', 'c@x.io', 'worker'), ($4, 'Eve', 'eve@x.io', 'worker')`, [USER_A, USER_B, USER_C, ADMIN_MADE]);
      await pool.query(`insert into presets (user_id, position_name, value) select $1, 'p' || i, 100 from generate_series(1, 49) i`, [USER_C]);
      await pool.query(`insert into routines (user_id, routine_name, sit_minutes, stand_minutes) select $1, 'r' || i, 30, 10 from generate_series(1, 49) i`, [USER_C]);
      await pool.query(`insert into presets (user_id, position_name, value) values ($1, 'Eve desk', 90)`, [ADMIN_MADE]);
      fake = await new Promise((resolve) => {
        const s = http.createServer((req, res) => {
          const token = (req.headers.authorization ?? '').replace('Bearer ', '');
          if (!req.url.startsWith('/auth/v1/user') || !token) return res.writeHead(401).end('{}');
          const { sub } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: sub, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() }));
        });
        s.listen(0, '127.0.0.1', () => resolve(s));
      });
      server = await startApi({
        DATABASE_URL: `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`,
        SUPABASE_URL: `http://127.0.0.1:${fake.address().port}`,
        SUPABASE_PUBLISHABLE_KEY: 'test-key',
        HEALTH_LOOP: '0',
      });
      const apiUrl = server.url;
      const id = {};
      const A = USER_A;
      const B = USER_B;
      const steps = [
        [null, 'GET', '/api/presets', undefined, 401],
        [A, 'POST', '/api/presets', { position_name: ' Sit ', value: 72 }, 201, (p) => { id.sit = p.preset_id; assert.deepEqual([p.user_id, p.position_name, p.value], [A, 'Sit', 72]); }],
        [A, 'POST', '/api/presets', { position_name: 'Stand', value: 115 }, 201, (p) => (id.stand = p.preset_id)],
        [A, 'POST', '/api/presets', { position_name: 'Too high', value: 133 }, 400],
        [A, 'POST', '/api/presets', { position_name: 'Sneaky', value: 100, user_id: B }, 400], // owner never from the body
        [A, 'PATCH', () => `/api/presets/${id.sit}`, { value: 75 }, 200, (p) => assert.equal(p.value, 75)],
        [A, 'GET', '/api/presets', undefined, 200, (list) => assert.deepEqual(list.map((p) => [p.position_name, p.value]), [['Sit', 75], ['Stand', 115]])],
        [A, 'POST', '/api/routines', () => ({ routine_name: 'Day', sit_minutes: 45, stand_minutes: 15, sitting_preset_id: id.sit, standing_preset_id: id.stand }), 201,
          (r) => { id.day = r.routine_id; assert.equal(r.is_active, false); }],
        [A, 'POST', '/api/routines', { routine_name: 'Focus', sit_minutes: 30, stand_minutes: 10 }, 201, (r) => (id.focus = r.routine_id)],
        [A, 'POST', '/api/routines', { routine_name: 'Day', sit_minutes: 1, stand_minutes: 1 }, 409],
        [A, 'POST', '/api/routines', { routine_name: 'Zero', sit_minutes: 0, stand_minutes: 1 }, 400],
        [A, 'PATCH', () => `/api/routines/${id.day}`, { sit_minutes: 50 }, 200, (r) => assert.equal(r.sit_minutes, 50)],
        [A, 'POST', () => `/api/routines/${id.day}/activate`, undefined, 200, (r) => assert.equal(r.is_active, true)],
        [A, 'POST', () => `/api/routines/${id.focus}/activate`, undefined, 200],
        [A, 'GET', '/api/routines', undefined, 200, (list) => assert.deepEqual(list.map((r) => [r.routine_name, r.is_active]), [['Day', false], ['Focus', true]])],
        // B sees none of A's rows and can't touch them
        [B, 'GET', '/api/presets', undefined, 200, (list) => assert.deepEqual(list, [])],
        [B, 'GET', '/api/routines', undefined, 200, (list) => assert.deepEqual(list, [])],
        [B, 'PATCH', () => `/api/presets/${id.sit}`, { value: 100 }, 404],
        [B, 'DELETE', () => `/api/presets/${id.sit}`, undefined, 404],
        [B, 'PATCH', () => `/api/routines/${id.day}`, { sit_minutes: 5 }, 404],
        [B, 'POST', () => `/api/routines/${id.day}/activate`, undefined, 404],
        [B, 'POST', () => `/api/routines/${id.focus}/deactivate`, undefined, 404],
        [B, 'DELETE', () => `/api/routines/${id.day}`, undefined, 404],
        [B, 'POST', '/api/routines', () => ({ routine_name: 'Mine', sit_minutes: 30, stand_minutes: 10, standing_preset_id: id.stand }), 404],
        [B, 'POST', '/api/routines', { routine_name: 'Own', sit_minutes: 30, stand_minutes: 10 }, 201, (r) => (id.bOwn = r.routine_id)],
        [B, 'PATCH', () => `/api/routines/${id.bOwn}`, () => ({ standing_preset_id: id.stand }), 404],
        [A, 'DELETE', `/api/presets/${MISSING}`, undefined, 404],
        [USER_C, 'POST', '/api/presets', { position_name: 'p50', value: 100 }, 201],
        [USER_C, 'POST', '/api/presets', { position_name: 'p51', value: 100 }, 409],
        [USER_C, 'POST', '/api/routines', { routine_name: 'r50', sit_minutes: 30, stand_minutes: 10 }, 201],
        [USER_C, 'POST', '/api/routines', { routine_name: 'r51', sit_minutes: 30, stand_minutes: 10 }, 409],
        [{ sub: NEW_SUB, email: 'EVE@x.io', app_metadata: { provider: 'google' } }, 'GET', '/api/presets', undefined, 200,
          (list) => assert.deepEqual(list.map((p) => [p.user_id, p.position_name]), [[ADMIN_MADE, 'Eve desk']])],
        [{ sub: NEW_SUB, email: 'eve@x.io', app_metadata: { provider: 'email' } }, 'GET', '/api/presets', undefined, 403],
        [A, 'POST', () => `/api/routines/${id.focus}/deactivate`, undefined, 200, (r) => assert.equal(r.is_active, false)],
        [A, 'DELETE', () => `/api/presets/${id.stand}`, undefined, 204],
        [A, 'DELETE', () => `/api/routines/${id.focus}`, undefined, 204],
        [A, 'GET', '/api/routines', undefined, 200, (list) => assert.deepEqual(list.map((r) => [r.routine_name, r.sit_minutes, r.standing_preset_id]), [['Day', 50, null]])],
      ];
      for (const [who, method, path, body, status, check] of steps) {
        const url = typeof path === 'function' ? path() : path;
        const json = typeof body === 'function' ? body() : body;
        const res = await fetch(`${apiUrl}${url}`, {
          method,
          headers: { ...(who && { Cookie: sessionCookie(who) }), ...(json && { 'Content-Type': 'application/json' }) },
          body: json && JSON.stringify(json),
        });
        const text = await res.text();
        assert.equal(res.status, status, `${JSON.stringify(who)} ${method} ${url}: ${text}`);
        if (check) await check(JSON.parse(text));
      }
      for (const method of ['PATCH', 'DELETE']) {
        const res = await fetch(`${apiUrl}/api/presets/${id.sit}`, { method, headers: { Cookie: sessionCookie(B), 'Content-Type': 'application/json' }, body: method === 'PATCH' ? '{"value":90}' : undefined });
        assert.equal(res.status, 404, `B ${method} on A's preset`);
      }
      const mine = await (await fetch(`${apiUrl}/api/presets`, { headers: { Cookie: sessionCookie(A) } })).json();
      assert.equal(mine.find((p) => p.preset_id === id.sit)?.value, 75);
    } finally {
      if (server) await new Promise((r) => (server.child.once('exit', r), server.child.kill()));
      fake?.close();
      fake?.closeAllConnections?.();
      await pool.end();
      await db.query(`drop schema if exists ${SCHEMA} cascade; drop schema if exists ${AUTH} cascade`);
    }
  }],
]));


dbTest("POST /api/users stores a valid user and rejects bad, duplicate or conflicting input without storing anything.", () => runCases([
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
    assert.equal((await q(OTHER_USERS)).length, 1);
  }],
  ['POST: a taken desk is 409 and no user is created; a missing desk is 422', async () => {
    await reset();
    await addUser('Amy', 'amy@x.dk', 'worker', D1);
    assert.equal((await post({ name: 'Bob', email: 'bob@x.dk', role: 'worker', desk_id: D1 })).status, 409);
    assert.equal((await post({ name: 'Bob', email: 'bob@x.dk', role: 'worker', desk_id: MISSING })).status, 422);
    assert.equal((await q(OTHER_USERS)).length, 1);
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
    assert.equal((await post('{"name":')).status, 400);
    assert.equal((await q(OTHER_USERS)).length, 0);
    assert.equal((await post({ ...ok, name: 'x'.repeat(100) })).status, 201);
  }],
  ['POST with an UPPERCASE desk_id works and assigns the desk', async () => {
    await reset();
    const res = await post({ name: 'Amy', email: 'amy@x.dk', role: 'worker', desk_id: D1.toUpperCase() });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).desk_id, D1);
    assert.equal(await deskOwner(D1), (await q(OTHER_USERS))[0].user_id);
  }],
  ['POST without a JSON content type is 400', async () => {
    await reset();
    const res = await call('/api/users', { method: 'POST', body: JSON.stringify({ name: 'Amy', email: 'amy@x.dk', role: 'worker' }) });
    assert.equal(res.status, 400);
    assert.ok((await res.json()).error);
    assert.equal((await q(OTHER_USERS)).length, 0);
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
    assert.equal((await call('/api/users')).status, 200);
  }],
]));


dbTest("PATCH changes role and desk, frees the old desk, and refuses another user's desk with 409.", () => runCases([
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

    assert.equal((await (await patch(id, { desk_id: D2 })).json()).desk_id, D2);

    const freed = await patch(id, { desk_id: null });
    assert.equal(freed.status, 200);
    assert.equal((await freed.json()).desk_id, null);
    assert.equal(await deskOwner(D2), null);
    assert.equal((await patch(id, { desk_id: null })).status, 200);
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
    assert.equal(await deskOwner(D1), id);
    for (const body of [{}, { role: 'boss' }, { role: null }, { desk_id: 'x' }, { desk_id: 5 }, { name: 'New' }, { role: 'admin', email: 'a@b.dk' }, []]) {
      assert.equal((await patch(id, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await patch('not-a-uuid', { role: 'admin' })).status, 400);
    const noType = await call(`/api/users/${id}`, { method: 'PATCH', body: '{"role":"admin"}' });
    assert.equal(noType.status, 400);
  }],
]));


// Each race is repeated a few times, because without the locks it only goes wrong some of the time.
const ROUNDS = 8;
const statuses = (responses) => responses.map((r) => r.status).sort();

dbTest("Two requests at the same time for the same unique thing give exactly one winner.", () => runCases([
  ['race: two POSTs with the same email (different letter case) give one 201 and one 409', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      await reset();
      const res = await Promise.all([
        post({ name: 'A', email: 'Amy@x.dk', role: 'worker' }),
        post({ name: 'B', email: 'amy@X.dk', role: 'worker' }),
      ]);
      assert.deepEqual(statuses(res), [201, 409], `round ${i}`);
      assert.equal((await q(OTHER_USERS)).length, 1, `round ${i}`);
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
      assert.equal((await q(OTHER_USERS)).length, 1, `round ${i}`);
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
  ['two admins removing each other at the same moment: one wins, the other gets 403, so an admin is always left', async () => {
    for (const [method, body] of [['PATCH', { role: 'worker' }], ['DELETE', undefined]]) {
      await reset();
      const other = await addUser('Oli', 'oli@x.dk', 'admin');
      await q('begin');
      try {
        await q(method === 'PATCH' ? `update users set role = 'worker' where user_id = $1` : 'delete from users where user_id = $1', [ADMIN]);
        const request = call(`/api/users/${other}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const deadline = Date.now() + 5000;
        while (!(await q(`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).length) {
          assert.ok(Date.now() < deadline, 'the request should wait for the other transaction');
          await new Promise((r) => setTimeout(r, 20));
        }
        await q('commit');
        const res = await request;
        assert.equal(res.status, 403, method);
        assert.deepEqual(await res.json(), { error: 'Forbidden' });
      } finally {
        await q('rollback');
      }
      assert.deepEqual(await q(`select user_id from users where role = 'admin'`), [{ user_id: other }]);
    }
  }],
]));

dbTest("DELETE removes a user and what they own, frees the desk, and rolls back fully on a failure.", () => runCases([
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
    await q('create table extra_blocker (user_id uuid references users)');
    await q('insert into extra_blocker values ($1)', [id]);
    try {
      const res = await del(id);
      assert.equal(res.status, 500);
      assert.equal((await res.json()).error, 'Internal server error');
      assert.equal(await deskOwner(D1), id);
      assert.equal((await q('select * from users where user_id = $1', [id])).length, 1);
    } finally {
      await q('drop table extra_blocker');
    }
  }],
  ['an admin cannot delete themselves or remove their own admin role (409), and nothing changes', async () => {
    await reset();
    const delRes = await call(`/api/users/${ADMIN}`, { method: 'DELETE' });
    assert.equal(delRes.status, 409);
    assert.deepEqual(await delRes.json(), { error: 'You cannot delete your own account' });
    for (const role of ['worker', 'maintenance_worker']) {
      const res = await patch(ADMIN, { role });
      assert.equal(res.status, 409);
      assert.deepEqual(await res.json(), { error: 'You cannot remove your own admin role' });
    }
    assert.deepEqual((await q('select role from users where user_id = $1', [ADMIN]))[0], { role: 'admin' });
    assert.equal((await patch(ADMIN, { role: 'admin' })).status, 200);
    assert.equal((await patch(ADMIN, { desk_id: D1 })).status, 200);
    const other = await addUser('Oli', 'oli@x.dk', 'admin');
    assert.equal((await patch(other, { role: 'worker' })).status, 200);
    assert.equal((await call(`/api/users/${other}`, { method: 'DELETE' })).status, 204);
  }],
]));

const R_ADMIN = '11111111-1111-4111-8111-111111111111';
const R_WORKER = '22222222-2222-4222-8222-222222222222';
const R_MAINT = '33333333-3333-4333-8333-333333333333';
const R_NOBODY = '99999999-9999-4999-8999-999999999999';
const R_BROKEN_DB = '00000000-0000-4000-8000-000000000000';
const R_USERS = {
  [R_ADMIN]: { user_id: R_ADMIN, role: 'admin' },
  [R_WORKER]: { user_id: R_WORKER, role: 'worker' },
  [R_MAINT]: { user_id: R_MAINT, role: 'maintenance_worker' },
};
let rLookups = 0;
async function rFindUser(claims) {
  rLookups++;
  if (claims.sub === R_BROKEN_DB) throw new Error('connect ECONNREFUSED db.example.com:5432');
  return R_USERS[claims.sub] ?? null;
}
let rolesApp;
let rolesUrl;
async function rolesServer() {
  if (rolesApp) return;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const sub = req.get('x-test-user');
    if (sub) req.user = { sub, role: req.get('x-test-role') ?? 'authenticated' };
    next();
  });
  const load = loadUser({ findUser: rFindUser, db: {} }); // db: anything truthy, findUser never uses it here
  app.get('/admin', load, requireRole('admin'), (req, res) => res.json({ ok: true, role: req.dbUser.role }));
  app.get('/staff', load, requireRole('admin', 'maintenance_worker'), (_req, res) => res.json({ ok: true }));
  app.get('/me', load, (req, res) => res.json({ user_id: req.dbUser.user_id }));
  app.get('/twice', load, load, (_req, res) => res.json({ ok: true }));
  app.get('/stats/:userId', load, requireSelf('userId'), (_req, res) => res.json({ ok: true }));
  app.get('/export/:userId', load, requireSelf('userId', 'admin'), (_req, res) => res.json({ ok: true }));
  app.post('/beat', load, requireSelfInBody('userId'), (_req, res) => res.json({ ok: true }));
  app.get('/forgot-load', requireRole('admin'), (_req, res) => res.json({ ok: true }));
  app.get('/forgot-load-self/:userId', requireSelf('userId'), (_req, res) => res.json({ ok: true }));
  app.get('/no-db', loadUser({ findUser: rFindUser, db: null }), (_req, res) => res.json({ ok: true }));
  app.use((_err, _req, res, _next) => res.status(500).json({ error: 'Internal server error' }));
  await new Promise((resolve) => {
    rolesApp = app.listen(0, '127.0.0.1', resolve);
  });
  rolesUrl = `http://127.0.0.1:${rolesApp.address().port}`;
}
const rget = (path, user, extra = {}) =>
  fetch(rolesUrl + path, { headers: user ? { 'x-test-user': user, ...extra } : extra });
const rbeat = (user, body) =>
  fetch(`${rolesUrl}/beat`, { method: 'POST', headers: { 'x-test-user': user, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });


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
    assert.equal((await call('/api/nope', {}, server)).status, 404);
  }],
  ['no database: 400 for a bad uuid, 401 without a login, 503 when logged in; the old health route still works', async () => {
    const url = await urlApi({ SIMULATOR_URL: 'http://127.0.0.1:1' });
    assert.equal((await fetch(`${url}/api/health/nope`)).status, 400);
    assert.equal((await fetch(`${url}/api/health/${USER_A}`)).status, 401);
    const res = await getAs(url, `/api/health/${USER_A}`, USER_A);
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: 'Database not configured' });
    assert.equal((await fetch(`${url}/api/health`)).status, 503);
  }],
  ['admin lists are off by default: /api/health/activity and GET /api/presence answer 404, with or without a database', async () => {
    const url = await urlApi({ SIMULATOR_URL: 'http://127.0.0.1:1' });
    assert.equal((await fetch(`${url}/api/health/activity`)).status, 404);
    assert.equal((await fetch(`${url}/api/presence`)).status, 404);
    assert.equal((await postAt(url, { userId: USER_A })).status, 401);
    const other = await urlApi({ SIMULATOR_URL: 'http://127.0.0.1:1', ENABLE_USER_ADMIN_API: 'true' });
    assert.equal((await fetch(`${other}/api/presence`)).status, 404);
    const on = await urlApi({ SIMULATOR_URL: 'http://127.0.0.1:1', ENABLE_USER_ADMIN_API: '1' });
    assert.equal((await fetch(`${on}/api/health/activity`)).status, 401);
    assert.equal((await fetch(`${on}/api/presence`)).status, 401);
    assert.equal((await getAs(on, '/api/presence', ADMIN)).status, 503);
  }],
  ['stats is 28-day history: 404 unless ENABLE_USER_ADMIN_API=1; heights are always there but need a login', async () => {
    const url = await urlApi({ SIMULATOR_URL: 'http://127.0.0.1:1' });
    assert.equal((await getAs(url, `/api/stats/${USER_C}`)).status, 404);
    assert.equal((await getAs(url, '/api/stats/nope')).status, 404);
    assert.equal((await getAs(url, `/api/heights/${USER_C}`)).status, 401);
    assert.equal((await getAs(url, `/api/heights/${USER_C}`, USER_C)).status, 503);
  }],
  ['stats and heights without a database: 400 for a bad uuid, 401 without a login, 503 when logged in', async () => {
    const url = await urlApi({ SIMULATOR_URL: 'http://127.0.0.1:1', ENABLE_USER_ADMIN_API: '1' });
    assert.equal((await getAs(url, '/api/stats/nope')).status, 400);
    assert.equal((await getAs(url, '/api/heights/nope')).status, 400);
    assert.equal((await getAs(url, `/api/stats/${USER_C}`)).status, 401);
    assert.equal((await getAs(url, `/api/stats/${USER_C}`, USER_C)).status, 503);
    assert.equal((await getAs(url, `/api/heights/${USER_C}`, USER_C)).status, 503);
  }],
  ['gated off: export and delete answer 404 without ENABLE_USER_ADMIN_API=1 (exactly "1")', async () => {
    for (const flag of ['', 'true']) {
      const url = await urlApi({ ENABLE_USER_ADMIN_API: flag });
      assert.equal((await fetch(`${url}/api/users/${U(1)}/export`)).status, 404);
      assert.equal((await delAt(`${url}/api/users/${U(1)}/data`, { confirm: 'DELETE' })).status, 404);
    }
  }],
  ['switched on without a database: bad uuid 400, 401 without a login, 503 when logged in', async () => {
    const url = await urlApi({ ENABLE_USER_ADMIN_API: '1' });
    assert.equal((await fetch(`${url}/api/users/nope/export`)).status, 400);
    assert.equal((await delAt(`${url}/api/users/nope/data`, { confirm: 'DELETE' })).status, 400);
    assert.equal((await fetch(`${url}/api/users/${U(1)}/export`)).status, 401);
    assert.equal((await delAt(`${url}/api/users/${U(1)}/data`, { confirm: 'DELETE' })).status, 401);
    assert.equal((await fetch(`${url}/api/users/${U(1)}/export`, { headers: asUser(U(1)) })).status, 503);
    assert.equal((await delAs(`${url}/api/users/${U(1)}/data`, undefined, U(1))).status, 503);
  }],
  ['HEAD export: 400 for a bad uuid, 401 without a login, 404 when gated off', async () => {
    const url = await urlApi({ ENABLE_USER_ADMIN_API: '1' });
    const head = (u, id) => fetch(`${u}/api/users/${id}/export`, { method: 'HEAD' });
    assert.equal((await head(url, 'nope')).status, 400);
    assert.equal((await head(url, U(1))).status, 401);
    assert.equal((await head(await urlApi({}), U(1))).status, 404);
  }],
  ['without DATABASE_URL the functions say the database is not configured', async () => {
    await assert.rejects(users.getAllUsers(), /Database not configured/);
    await assert.rejects(presets.createPreset({ user_id: MISSING, position_name: 'Sit', value: 70 }), /Database not configured/);
  }, true],
  ['admin routes: no login or a forged token is 401, and the database is never asked', async () => {
    const dead = await freePort();
    const server = await startApi({ ENABLE_USER_ADMIN_API: '1', DATABASE_URL: `postgresql://user:pw@127.0.0.1:${dead}/postgres` });
    const forged = supabase.loginCookie(ADMIN, { valid: false });
    for (const cookie of ['', forged]) {
      for (const [method, path] of ADMIN_ROUTES) {
        const res = await call(path, { method, headers: { cookie } }, server);
        assert.equal(res.status, 401, `${method} ${path} with ${cookie ? 'forged token' : 'no login'}`);
        assert.deepEqual(await res.json(), { error: 'Unauthorized' });
      }
    }
    assert.ok(!/Users API error|Login lookup error/.test(server.out), 'the database was asked before the login was checked');
  }],
  ['admin routes: 503 "Login not configured" without the Supabase settings', async () => {
    const dead = await freePort();
    const server = await startApi({
      ENABLE_USER_ADMIN_API: '1',
      DATABASE_URL: `postgresql://user:pw@127.0.0.1:${dead}/postgres`,
      SUPABASE_URL: '',
    });
    const res = await call('/api/users', {}, server);
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: 'Login not configured' });
    for (const path of ['/api/auth/me', '/api/auth/google', '/api/auth/callback']) {
      const r = await call(path, {}, server);
      assert.equal(r.status, 503, path);
      assert.deepEqual(await r.json(), { error: 'Login not configured' }, path);
    }
    assert.equal((await call('/api/nope', {}, server)).status, 404);
  }],
  ['role checks: 401 when not logged in, 403 when not in the users table or not allowed, 200 for an allowed role, and the role in the token is ignored', async () => {
    await rolesServer();
    {
    const res = await rget('/admin');
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: 'Unauthorized' });
    }
    {
    const res = await rget('/admin', R_NOBODY);
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'No HeightHub account for this login' });
    }
    {
    const res = await rget('/admin', R_WORKER);
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'Forbidden' });
    }
    {
    const res = await rget('/admin', R_ADMIN);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, role: 'admin' });
    }
    {
    assert.equal((await rget('/staff', R_ADMIN)).status, 200);
    assert.equal((await rget('/staff', R_MAINT)).status, 200);
    assert.equal((await rget('/staff', R_WORKER)).status, 403);
    }
    {
    // A worker whose token claims "admin" must still be refused.
    const res = await rget('/admin', R_WORKER, { 'x-test-role': 'admin' });
    assert.equal(res.status, 403);
    }
  }],
  ['role checks: loadUser alone lets any registered user in and looks up once, requireSelf and requireSelfInBody let in only the person themselves (or an allowed role)', async () => {
    await rolesServer();
    {
    const res = await rget('/me', R_WORKER);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { user_id: R_WORKER });
    assert.equal((await rget('/me', R_NOBODY)).status, 403);
    }
    {
    const lookupsBefore = rLookups;
    assert.equal((await rget('/twice', R_WORKER)).status, 200);
    assert.equal(rLookups - lookupsBefore, 1);
    }
    {
    assert.equal((await rget(`/stats/${R_WORKER}`, R_WORKER)).status, 200);
    assert.equal((await rget(`/stats/${R_WORKER.toUpperCase()}`, R_WORKER)).status, 200);
    assert.equal((await rget(`/stats/${R_ADMIN}`, R_WORKER)).status, 403);
    assert.equal((await rget(`/stats/${R_WORKER}`, R_ADMIN)).status, 403);
    assert.equal((await rget('/stats/not-a-uuid', R_WORKER)).status, 200);
    }
    {
    assert.equal((await rget(`/export/${R_WORKER}`, R_ADMIN)).status, 200);
    assert.equal((await rget(`/export/${R_WORKER}`, R_MAINT)).status, 403);
    assert.equal((await rget(`/export/${R_MAINT}`, R_MAINT)).status, 200);
    }
    {
    assert.equal((await rbeat(R_WORKER, { userId: R_WORKER })).status, 200);
    assert.equal((await rbeat(R_WORKER, { userId: R_WORKER.toUpperCase() })).status, 200);
    assert.equal((await rbeat(R_WORKER, { userId: R_ADMIN })).status, 403);
    }
  }],
  ['role checks: a database error is 503 without the host, no database is 503, a missing loadUser fails closed (500), unknown roles crash at start-up', async () => {
    await rolesServer();
    {
    const res = await rget('/admin', R_BROKEN_DB);
    assert.equal(res.status, 503);
    const text = await res.text();
    assert.deepEqual(JSON.parse(text), { error: 'Database not reachable' });
    assert.ok(!text.includes('db.example.com'));
    }
    {
    const res = await rget('/no-db', R_WORKER);
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: 'Database not configured' });
    }
    {
    assert.equal((await rget('/forgot-load', R_ADMIN)).status, 500);
    assert.equal((await rget(`/forgot-load-self/${R_ADMIN}`, R_ADMIN)).status, 500);
    }
    {
    assert.throws(() => requireRole('admn'), /unknown role/);
    assert.throws(() => requireRole('cleaner'), /unknown role/);
    assert.throws(() => requireRole(), /at least one role/);
    assert.throws(() => requireSelf('userId', 'superuser'), /unknown role/);
    }
  }],
], { skipDb: !!(process.env.DATABASE_URL || DB_URL) }));

