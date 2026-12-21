// Tests for adaptive reminders (reminder_events, GET /api/health, GET /api/stats) and the "my data" routes
// (GET /api/users/:id/export, DELETE /api/users/:id/data), run against the real server.
// The database tests need a throwaway Postgres on localhost (TEST_DATABASE_URL) and are skipped without it.
// They work in their own schema (reminderdata_test). The "gated off" tests always run.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { testDbProblem } from './testDb.js';
import { startFakeSupabase } from './fakeSupabase.js';

const DB_URL = process.env.TEST_DATABASE_URL;
const SKIP = DB_URL ? false : 'TEST_DATABASE_URL is not set (needs a throwaway Postgres on localhost)';
const dbTest = (name, fn) => test(name, { skip: SKIP }, fn);
const SCHEMA = 'reminderdata_test';
const AUTH = 'reminderdata_test_auth';
const U = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const [FRESH, TRAINED, ROUTINE, RESOLVE, GONE] = [U(1), U(2), U(3), U(4), U(5)];
const NOBODY = U(9);
const CACHED = U(6);
const OVERNIGHT = U(7);
// as(id) logs in as that user
const ADMIN = 'adadadad-adad-4ada-8ada-adadadadadad';
let supabase;
const as = (id) => ({ cookie: supabase.loginCookie(id) });

let db;
let dbUrl;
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
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), SIMULATOR_URL: 'http://127.0.0.1:1', SIMULATOR_API_KEY: 'testkey123', DATABASE_URL: '', ENABLE_USER_ADMIN_API: '', HEALTH_LOOP: '0', SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: 'test-key', ...env },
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
const api = (extra = {}) => startApi({ DATABASE_URL: dbUrl, ENABLE_USER_ADMIN_API: '1', ...extra });
const json = async (res) => ({ status: res.status, body: await res.json() });
// user: who is logged in (null = nobody)
const del = (url, body, user = null) =>
  fetch(url, { method: 'DELETE', headers: { 'Content-Type': 'application/json', ...(user ? as(user) : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });

// n resolved events for one arm
const events = (userId, arm, wins, losses) =>
  db.query(
    `insert into reminder_events (user_id, fired_at, arm_min, stood_within_10, resolved)
     select $1, now() - (g + 100 + $2::int * 20) * interval '1 day', $2::int, g <= $3::int, true from generate_series(1, $3::int + $4::int) g`,
    [userId, arm, wins, losses],
  );

before(async () => {
  supabase = await startFakeSupabase();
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
  for (const [i, id] of [FRESH, TRAINED, ROUTINE, RESOLVE, GONE, CACHED, OVERNIGHT].entries()) {
    await db.query(`insert into ${AUTH}.users (id) values ($1)`, [id]);
    await db.query(`insert into users (user_id, name, email, role) values ($1, $2, $3, 'worker')`, [id, `User ${i}`, `u${i}@x.io`]);
  }
  await db.query(`insert into ${AUTH}.users (id) values ($1)`, [ADMIN]);
  await db.query(`insert into users (user_id, name, email, role) values ($1, 'Ada', 'ad@x.io', 'admin')`, [ADMIN]);
});

after(async () => {
  await Promise.all(children.map((c) => (c.exitCode === null ? new Promise((r) => (c.once('exit', r), c.kill())) : null)));
  await db?.query(`drop schema if exists ${SCHEMA} cascade; drop schema if exists ${AUTH} cascade`);
  await db?.end();
  await supabase?.close();
});

dbTest('my data: only the person or an admin may export or delete it, and the confirm body is checked after the login', async () => {
  const url = await api();
  const target = `${url}/api/users/${FRESH}/data`;
  // nobody logged in, another worker, a login without a HeightHub account
  assert.equal((await fetch(`${url}/api/users/${FRESH}/export`)).status, 401);
  assert.equal((await fetch(`${url}/api/users/${FRESH}/export`, { headers: as(TRAINED) })).status, 403);
  assert.equal((await fetch(`${url}/api/users/${FRESH}/export`, { headers: as(NOBODY) })).status, 403);
  assert.equal((await del(target, { confirm: 'DELETE' })).status, 401);
  assert.equal((await del(target, { confirm: 'DELETE' }, TRAINED)).status, 403);
  // the person themselves and an admin (on their behalf) may
  assert.equal((await fetch(`${url}/api/users/${FRESH}/export`, { headers: as(FRESH) })).status, 200);
  assert.equal((await fetch(`${url}/api/users/${FRESH}/export`, { headers: as(ADMIN) })).status, 200);
  assert.equal((await del(target, undefined, FRESH)).status, 400); // no confirm body
  assert.equal((await del(target, { confirm: 'DELETE' }, ADMIN)).status, 200);
});
