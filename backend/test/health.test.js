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

// ===== presence heartbeat =====
// The heartbeat is sent by the person themselves, so by default it logs in as body.userId. user = null sends it without a login.
const loginFor = (body, user) => (user === undefined ? body?.userId : user);
const beatHeaders = (headers, user) => ({ ...headers, ...(typeof user === 'string' && user ? as(user) : {}) });
const post = (url, body, headers = { 'Content-Type': 'application/json' }, user = loginFor(body, undefined)) =>
  fetch(`${url}/api/presence/heartbeat`, { method: 'POST', headers: beatHeaders(headers, user), body: typeof body === 'string' ? body : JSON.stringify(body) });

const del = (url, body, headers = { 'Content-Type': 'application/json' }, user = loginFor(body, undefined)) =>
  fetch(`${url}/api/presence/heartbeat`, { method: 'DELETE', headers: beatHeaders(headers, user), body: typeof body === 'string' ? body : JSON.stringify(body) });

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
