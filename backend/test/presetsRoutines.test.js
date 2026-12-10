// /api/presets and /api/routines against a real Postgres (TEST_DATABASE_URL) and the real server.
// Login is faked: SUPABASE_URL points at a small local server that accepts any token, and each request carries a
// session cookie for user A or B, so the real requireAuth and users lookup run.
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
const SCHEMA = 'presets_test';
const AUTH = 'presets_test_auth';
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const MISSING = '99999999-9999-4999-8999-999999999999';
const USER_C = '33333333-3333-4333-8333-333333333333'; // starts with 49 presets and 49 routines, for the cap of 50
const ADMIN_MADE = '44444444-4444-4444-8444-444444444444'; // a row an admin created: its id is not the login's sub
const NEW_SUB = '55555555-5555-4555-8555-555555555555'; // a Google login with no users row of its own

let db;
let supabase;
let api;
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
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), SIMULATOR_URL: 'http://127.0.0.1:1', SIMULATOR_API_KEY: 'testkey123', HEALTH_LOOP: '0', ENABLE_USER_ADMIN_API: '', ...env },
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

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
// The cookie @supabase/ssr reads for SUPABASE_URL http://127.0.0.1:<port>: an unsigned HS256 token the fake accepts
// who: a user id, or claims ({ sub, email, app_metadata }) for the email fallback
function sessionCookie(who) {
  const claims = typeof who === 'string' ? { sub: who } : who;
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const token = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ ...claims, exp, role: 'authenticated' })}.c2ln`; // signature 'sig', never checked by the fake
  const session = { access_token: token, refresh_token: 'r', expires_in: 3600, expires_at: exp, token_type: 'bearer', user: { id: claims.sub } };
  return `sb-127-auth-token=base64-${b64(session)}`;
}

before(async () => {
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
  await db.query(`insert into ${AUTH}.users (id) values ($1), ($2), ($3), ($4)`, [USER_A, USER_B, USER_C, ADMIN_MADE]);
  await db.query(`insert into users (user_id, name, email, role) values ($1, 'Amy', 'a@x.io', 'worker'), ($2, 'Bob', 'b@x.io', 'worker'),
    ($3, 'Cat', 'c@x.io', 'worker'), ($4, 'Eve', 'eve@x.io', 'worker')`, [USER_A, USER_B, USER_C, ADMIN_MADE]);
  await db.query(`insert into presets (user_id, position_name, value) select $1, 'p' || i, 100 from generate_series(1, 49) i`, [USER_C]);
  await db.query(`insert into routines (user_id, routine_name, sit_minutes, stand_minutes) select $1, 'r' || i, 30, 10 from generate_series(1, 49) i`, [USER_C]);
  await db.query(`insert into presets (user_id, position_name, value) values ($1, 'Eve desk', 90)`, [ADMIN_MADE]);
  // Fake Supabase Auth: GET /auth/v1/user answers with the token's own sub
  supabase = await new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      const token = (req.headers.authorization ?? '').replace('Bearer ', '');
      if (!req.url.startsWith('/auth/v1/user') || !token) return res.writeHead(401).end('{}');
      const { sub } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: sub, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() }));
    });
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
  api = await startApi({
    DATABASE_URL: `${DB_URL}${DB_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${SCHEMA}`,
    SUPABASE_URL: `http://127.0.0.1:${supabase.address().port}`,
    SUPABASE_PUBLISHABLE_KEY: 'test-key',
  });
});

after(async () => {
  await Promise.all(children.map((c) => (c.exitCode === null && c.signalCode === null ? new Promise((r) => (c.once('exit', r), c.kill())) : null)));
  supabase?.close();
  supabase?.closeAllConnections?.();
  await db?.query(`drop schema if exists ${SCHEMA} cascade; drop schema if exists ${AUTH} cascade`);
  await db?.end();
});

dbTest('presets and routines: create, list, update, activate, delete, only for the logged-in owner', async () => {
  const id = {}; // ids from earlier steps
  const A = USER_A;
  const B = USER_B;
  // [who, method, path, body, status, check(json)]. who null = no session. Paths and bodies may use earlier ids.
  const steps = [
    [null, 'GET', '/api/presets', undefined, 401],
    [A, 'POST', '/api/presets', { position_name: ' Sit ', value: 72 }, 201, (p) => { id.sit = p.preset_id; assert.deepEqual([p.user_id, p.position_name, p.value], [A, 'Sit', 72]); }],
    [A, 'POST', '/api/presets', { position_name: 'Stand', value: 115 }, 201, (p) => (id.stand = p.preset_id)],
    [A, 'POST', '/api/presets', { position_name: 'Too high', value: 133 }, 400], // above the desk's 132 cm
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
    [B, 'POST', '/api/routines', () => ({ routine_name: 'Mine', sit_minutes: 30, stand_minutes: 10, standing_preset_id: id.stand }), 404], // A's preset
    [B, 'POST', '/api/routines', { routine_name: 'Own', sit_minutes: 30, stand_minutes: 10 }, 201, (r) => (id.bOwn = r.routine_id)],
    [B, 'PATCH', () => `/api/routines/${id.bOwn}`, () => ({ standing_preset_id: id.stand }), 404], // own routine, A's preset
    [A, 'DELETE', `/api/presets/${MISSING}`, undefined, 404],
    // At most 50 presets and 50 routines per user
    [USER_C, 'POST', '/api/presets', { position_name: 'p50', value: 100 }, 201],
    [USER_C, 'POST', '/api/presets', { position_name: 'p51', value: 100 }, 409],
    [USER_C, 'POST', '/api/routines', { routine_name: 'r50', sit_minutes: 30, stand_minutes: 10 }, 201],
    [USER_C, 'POST', '/api/routines', { routine_name: 'r51', sit_minutes: 30, stand_minutes: 10 }, 409],
    // Email fallback: a Google login with no row of its own gets the admin-made row with its email; other providers don't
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
    const res = await fetch(`${api}${url}`, {
      method,
      headers: { ...(who && { Cookie: sessionCookie(who) }), ...(json && { 'Content-Type': 'application/json' }) },
      body: json && JSON.stringify(json),
    });
    const text = await res.text();
    assert.equal(res.status, status, `${JSON.stringify(who)} ${method} ${url}: ${text}`);
    if (check) await check(JSON.parse(text));
  }
});
