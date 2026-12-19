// Tests for the "my data" routes (GET /api/users/:id/export, DELETE /api/users/:id/data) and the sit limit of
// GET /api/health, run against the real server.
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
const [FRESH, OTHER, ROUTINE, GONE] = [U(1), U(2), U(3), U(5)];
const NOBODY = U(9);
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

const sitFor = (userId, minutes) => db.query(`insert into health (user_id, position, recorded_at) values ($1, 'sitting', now() - $2 * interval '1 minute')`, [userId, minutes]);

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
  for (const [i, id] of [FRESH, OTHER, ROUTINE, GONE].entries()) {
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

// my data: gating and validation
test('gated off: export and delete answer 404 without ENABLE_USER_ADMIN_API=1 (exactly "1")', async () => {
  for (const flag of ['', 'true']) {
    const url = await startApi({ ENABLE_USER_ADMIN_API: flag });
    assert.equal((await fetch(`${url}/api/users/${U(1)}/export`)).status, 404);
    assert.equal((await del(`${url}/api/users/${U(1)}/data`, { confirm: 'DELETE' })).status, 404);
  }
});

test('switched on without a database: bad uuid 400, 401 without a login, 503 when logged in', async () => {
  const url = await startApi({ ENABLE_USER_ADMIN_API: '1' });
  assert.equal((await fetch(`${url}/api/users/nope/export`)).status, 400);
  assert.equal((await del(`${url}/api/users/nope/data`, { confirm: 'DELETE' })).status, 400);
  assert.equal((await fetch(`${url}/api/users/${U(1)}/export`)).status, 401);
  assert.equal((await del(`${url}/api/users/${U(1)}/data`, { confirm: 'DELETE' })).status, 401);
  // logged in: the login check needs the users table, so 503 before the route's own checks
  assert.equal((await fetch(`${url}/api/users/${U(1)}/export`, { headers: as(U(1)) })).status, 503);
  assert.equal((await del(`${url}/api/users/${U(1)}/data`, undefined, U(1))).status, 503);
});

test('HEAD export: 400 for a bad uuid, 401 without a login, 404 when gated off', async () => {
  const url = await startApi({ ENABLE_USER_ADMIN_API: '1' });
  const head = (u, id) => fetch(`${u}/api/users/${id}/export`, { method: 'HEAD' });
  assert.equal((await head(url, 'nope')).status, 400);
  assert.equal((await head(url, U(1))).status, 401);
  assert.equal((await head(await startApi({}), U(1))).status, 404);
});

dbTest('HEAD export: 204 for your own id (the Settings page probe), 403 for somebody else', async () => {
  const url = await api();
  const head = (id, user) => fetch(`${url}/api/users/${id}/export`, { method: 'HEAD', headers: as(user) });
  assert.equal((await head(FRESH, FRESH)).status, 204);
  assert.equal((await head(FRESH, OTHER)).status, 403);
});

dbTest('my data: only the person or an admin may export or delete it, and the confirm body is checked after the login', async () => {
  const url = await api();
  const target = `${url}/api/users/${FRESH}/data`;
  // nobody logged in, another worker, a login without a HeightHub account
  assert.equal((await fetch(`${url}/api/users/${FRESH}/export`)).status, 401);
  assert.equal((await fetch(`${url}/api/users/${FRESH}/export`, { headers: as(OTHER) })).status, 403);
  assert.equal((await fetch(`${url}/api/users/${FRESH}/export`, { headers: as(NOBODY) })).status, 403);
  assert.equal((await del(target, { confirm: 'DELETE' })).status, 401);
  assert.equal((await del(target, { confirm: 'DELETE' }, OTHER)).status, 403);
  // the person themselves and an admin (on their behalf) may
  assert.equal((await fetch(`${url}/api/users/${FRESH}/export`, { headers: as(FRESH) })).status, 200);
  assert.equal((await fetch(`${url}/api/users/${FRESH}/export`, { headers: as(ADMIN) })).status, 200);
  assert.equal((await del(target, undefined, FRESH)).status, 400); // no confirm body
  assert.equal((await del(target, { confirm: 'DELETE' }, ADMIN)).status, 200);
});

// my data: export and delete
dbTest('export is an attachment with the user, presets, routines, health rows and reminder events', async () => {
  const { rows } = await db.query(`insert into presets (user_id, position_name, value) values ($1, 'Stand', 105) returning preset_id`, [GONE]);
  await db.query(`insert into routines (user_id, routine_name, sit_minutes, stand_minutes, standing_preset_id) values ($1, 'Mornings', 40, 10, $2)`, [GONE, rows[0].preset_id]);
  await db.query(`insert into health (user_id, position, recorded_at, height_mm) values ($1, 'standing', '2026-11-30T08:00:00Z', 1100)`, [GONE]);
  await db.query(`insert into reminder_events (user_id, fired_at, arm_min, stood_within_10) values ($1, '2026-11-30T09:00:00Z', 40, true)`, [GONE]);
  const url = await api();
  const res = await fetch(`${url}/api/users/${GONE}/export`, { headers: as(GONE) });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="heighthub-data-.*\.json"$/);
  const body = await res.json();
  assert.deepEqual(body.account, { userId: GONE, name: 'User 3', email: 'u3@x.io', role: 'worker', createdAt: body.account.createdAt });
  assert.ok(!Number.isNaN(Date.parse(body.exportedAt)));
  assert.deepEqual(body.presets.map((p) => [p.name, p.heightCm]), [['Stand', 105]]);
  assert.deepEqual([body.routines[0].name, body.routines[0].sitMinutes, body.routines[0].active], ['Mornings', 40, false]);
  assert.deepEqual(body.positionHistory, [{ position: 'standing', recordedAt: '2026-11-30T08:00:00.000Z', heightMm: 1100 }]);
  assert.deepEqual(body.reminderEvents, [{ firedAt: '2026-11-30T09:00:00.000Z', limitMinutes: 40, stoodWithin10Minutes: true }]);
  assert.equal((await fetch(`${url}/api/users/${NOBODY}/export`, { headers: as(ADMIN) })).status, 404); // an admin asking for an unknown user
});

dbTest('delete: 400 without the confirm body, nothing deleted; with it, counts come back and the account and desk stay', async () => {
  await db.query(`insert into desks (manufacturer, mac_address, user_id) values ('Linak', 'cd:fb:1a:53:fb:e6', $1)`, [GONE]);
  await db.query(`insert into health (user_id, position) values ($1, 'sitting')`, [FRESH]); // someone else's row must survive
  const url = await api();
  const target = `${url}/api/users/${GONE}/data`;
  for (const body of [undefined, {}, { confirm: 'delete' }, { confirm: true }]) assert.equal((await del(target, body, GONE)).status, 400);
  assert.equal((await db.query('select count(*)::int as n from health where user_id = $1', [GONE])).rows[0].n, 1);

  const { status, body } = await json(await del(target, { confirm: 'DELETE' }, GONE));
  assert.equal(status, 200);
  assert.deepEqual(body, { deleted: { health: 1, reminderEvents: 1, presenceIntervals: 0 } });
  for (const t of ['health', 'reminder_events'])
    assert.equal((await db.query(`select count(*)::int as n from ${t} where user_id = $1`, [GONE])).rows[0].n, 0, t);
  for (const t of ['routines', 'presets']) // settings, not history: they stay
    assert.equal((await db.query(`select count(*)::int as n from ${t} where user_id = $1`, [GONE])).rows[0].n, 1, t);
  assert.equal((await db.query('select count(*)::int as n from users where user_id = $1', [GONE])).rows[0].n, 1);
  assert.equal((await db.query('select user_id from desks where mac_address = $1', ['cd:fb:1a:53:fb:e6'])).rows[0].user_id, GONE);
  assert.equal((await db.query('select count(*)::int as n from health where user_id = $1', [FRESH])).rows[0].n, 1);
  assert.equal((await del(`${url}/api/users/${NOBODY}/data`, { confirm: 'DELETE' }, ADMIN)).status, 404);
  await db.query('delete from health where user_id = $1', [FRESH]);
});

dbTest('a routine sets the sit limit', async () => {
  await sitFor(ROUTINE, 50);
  await db.query(`insert into routines (user_id, routine_name, sit_minutes, stand_minutes, is_active) values ($1, 'r', 30, 5, true)`, [ROUTINE]);
  const url = await api();
  const r = (await (await fetch(`${url}/api/health/${ROUTINE}`, { headers: as(ROUTINE) })).json()).reminder;
  assert.deepEqual([r.limitMinutes, r.source], [30, 'routine']);
});

dbTest('without the reminder_events table the default limit applies and export and delete still work', async () => {
  await db.query('drop table reminder_events');
  await sitFor(OTHER, 50);
  const url = await api();
  const r = (await (await fetch(`${url}/api/health/${OTHER}`, { headers: as(OTHER) })).json()).reminder;
  assert.deepEqual([r.limitMinutes, r.source], [45, 'default']);
  const exported = await (await fetch(`${url}/api/users/${OTHER}/export`, { headers: as(OTHER) })).json();
  assert.deepEqual(exported.reminderEvents, []);
  const res = await json(await del(`${url}/api/users/${OTHER}/data`, { confirm: 'DELETE' }, OTHER));
  assert.deepEqual(res.body.deleted, { health: 1, reminderEvents: 0, presenceIntervals: 0 });
});
