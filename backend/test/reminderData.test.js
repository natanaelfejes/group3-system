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
const DROPPED = U(8);
const OVERNIGHT = U(7);
const MIN = 60_000;
// Every route here needs a login (SCRUM-75): as(id) logs in as that user (fake Supabase, see fakeSupabase.js).
// Per-person data is for the person themselves; the GDPR routes and the user admin also allow ADMIN.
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

// ===== my data: gating and validation =====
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
  assert.equal((await head(FRESH, TRAINED)).status, 403);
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

// ===== my data: export and delete =====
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
  assert.deepEqual(body.account, { userId: GONE, name: 'User 4', email: 'u4@x.io', role: 'worker', createdAt: body.account.createdAt });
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

// ===== adaptive reminders =====
dbTest('fewer than 10 resolved events: the old limit applies and the reminder is logged once', async () => {
  await sitFor(FRESH, 50);
  const url = await api();
  const a = (await (await fetch(`${url}/api/health/${FRESH}`, { headers: as(FRESH) })).json()).reminder;
  assert.deepEqual([a.limitMinutes, a.source], [45, 'default']);
  await fetch(`${url}/api/health/${FRESH}`, { headers: as(FRESH) });
  const { rows } = await db.query('select arm_min, stood_within_10 from reminder_events where user_id = $1', [FRESH]);
  assert.deepEqual(rows, [{ arm_min: 45, stood_within_10: null }]);
  const stats = await (await fetch(`${url}/api/stats/${FRESH}`, { headers: as(FRESH) })).json();
  assert.equal(stats.adaptive, null);
  await db.query('delete from health where user_id = $1', [FRESH]);
  await db.query('delete from reminder_events where user_id = $1', [FRESH]);
});

dbTest('10 or more resolved events: the best arm sets the limit, the same all bout, and the stats say which works best', async () => {
  await events(TRAINED, 40, 12, 0);
  for (const arm of [30, 50, 60]) await events(TRAINED, arm, 0, 12);
  await sitFor(TRAINED, 50);
  const url = await api();
  for (let i = 0; i < 3; i++) {
    const r = (await (await fetch(`${url}/api/health/${TRAINED}`, { headers: as(TRAINED) })).json()).reminder;
    assert.deepEqual([r.limitMinutes, r.source], [40, 'adaptive']);
  }
  assert.equal((await db.query('select count(*)::int as n from reminder_events where user_id = $1 and stood_within_10 is null', [TRAINED])).rows[0].n, 1);
  assert.deepEqual((await (await fetch(`${url}/api/stats/${TRAINED}`, { headers: as(TRAINED) })).json()).adaptive, { bestMin: 40 });
});

dbTest('10 resolved events at a non-arm limit start adaptive: a candidate limit is tried, and no best limit is claimed yet', async () => {
  await events(FRESH, 45, 6, 4); // the old default, not one of the candidates
  await sitFor(FRESH, 70); // longer than the largest candidate, so a reminder is due whichever is sampled
  const url = await api();
  // before the health call logs (and later resolves) an event for the sampled candidate
  assert.equal((await (await fetch(`${url}/api/stats/${FRESH}`, { headers: as(FRESH) })).json()).adaptive, null);
  const r = (await (await fetch(`${url}/api/health/${FRESH}`, { headers: as(FRESH) })).json()).reminder;
  assert.equal(r.source, 'adaptive');
  assert.ok([30, 40, 50, 60].includes(r.limitMinutes));
  await db.query('delete from health where user_id = $1', [FRESH]);
  await db.query('delete from reminder_events where user_id = $1', [FRESH]);
});

dbTest('deleting a user forgets the cached limit and bout: the same sitting bout starts over with the old rules', async () => {
  await events(CACHED, 40, 12, 0);
  const since = new Date(Date.now() - 50 * MIN).toISOString();
  const sit = () => db.query(`insert into health (user_id, position, recorded_at) values ($1, 'sitting', $2)`, [CACHED, since]);
  await sit();
  const url = await api();
  const source = async () => (await (await fetch(`${url}/api/health/${CACHED}`, { headers: as(CACHED) })).json()).reminder.source;
  assert.equal(await source(), 'adaptive'); // bout and limit are now cached
  assert.equal((await del(`${url}/api/users/${CACHED}/data`, { confirm: 'DELETE' }, CACHED)).status, 200);
  await sit(); // same bout start, as if the desk kept reporting
  assert.equal(await source(), 'default');
});

dbTest('DELETE /api/users/:id also forgets the cached limit and bout', async () => {
  const makeUser = async () => {
    await db.query(`insert into ${AUTH}.users (id) values ($1) on conflict do nothing`, [DROPPED]);
    await db.query(`insert into users (user_id, name, email, role) values ($1, 'x', 'dropped@x.io', 'worker') on conflict do nothing`, [DROPPED]);
  };
  await makeUser();
  await events(DROPPED, 40, 12, 0);
  const since = new Date(Date.now() - 50 * MIN).toISOString();
  const sit = () => db.query(`insert into health (user_id, position, recorded_at) values ($1, 'sitting', $2)`, [DROPPED, since]);
  await sit();
  const url = await api();
  const source = async () => (await (await fetch(`${url}/api/health/${DROPPED}`, { headers: as(DROPPED) })).json()).reminder.source;
  assert.equal(await source(), 'adaptive');
  assert.equal((await del(`${url}/api/users/${DROPPED}`, undefined, ADMIN)).status, 204); // the user admin route: admins only
  await db.query(`delete from reminder_events where user_id = $1`, [DROPPED]);
  await makeUser(); // same id comes back, as if the desk kept reporting
  await sit();
  assert.equal(await source(), 'default');
});

dbTest('a bout longer than 180 min logs no reminder', async () => {
  await events(OVERNIGHT, 40, 12, 0);
  await sitFor(OVERNIGHT, 400);
  const url = await api();
  assert.equal((await fetch(`${url}/api/health/${OVERNIGHT}`, { headers: as(OVERNIGHT) })).status, 200);
  assert.equal((await db.query('select count(*)::int as n from reminder_events where user_id = $1 and stood_within_10 is null', [OVERNIGHT])).rows[0].n, 0);
});

dbTest('a routine beats adaptive, and logs nothing', async () => {
  await events(ROUTINE, 40, 12, 0);
  await sitFor(ROUTINE, 50);
  await db.query(`insert into routines (user_id, routine_name, sit_minutes, stand_minutes, is_active) values ($1, 'r', 30, 5, true)`, [ROUTINE]);
  const url = await api();
  const r = (await (await fetch(`${url}/api/health/${ROUTINE}`, { headers: as(ROUTINE) })).json()).reminder;
  assert.deepEqual([r.limitMinutes, r.source], [30, 'routine']);
  assert.equal((await db.query('select count(*)::int as n from reminder_events where user_id = $1 and stood_within_10 is null', [ROUTINE])).rows[0].n, 0);
});

dbTest('the reward is read from the health rows: standing within 10 min is a win, later is not, recent events wait', async () => {
  const at = (minAgo) => `now() - interval '${minAgo} minutes'`;
  await db.query(`insert into reminder_events (user_id, fired_at, arm_min) values ($1, ${at(120)}, 40), ($1, ${at(90)}, 40), ($1, ${at(5)}, 40)`, [RESOLVE]);
  await db.query(`insert into health (user_id, position, recorded_at) values ($1, 'standing', ${at(115)}), ($1, 'sitting', ${at(100)}), ($1, 'standing', ${at(70)})`, [RESOLVE]);
  const url = await api();
  await fetch(`${url}/api/stats/${RESOLVE}`, { headers: as(RESOLVE) }); // any read that asks for the arm stats resolves them
  const { rows } = await db.query('select stood_within_10 as s from reminder_events where user_id = $1 order by fired_at', [RESOLVE]);
  assert.deepEqual(rows.map((r) => r.s), [true, false, null]);
});

dbTest('before the SQL is run (no reminder_events table) everything still works with the old rules', async () => {
  await db.query('drop table reminder_events');
  const url = await api();
  const r = (await (await fetch(`${url}/api/health/${TRAINED}`, { headers: as(TRAINED) })).json()).reminder;
  assert.deepEqual([r.limitMinutes, r.source], [45, 'default']);
  const stats = await (await fetch(`${url}/api/stats/${TRAINED}`, { headers: as(TRAINED) })).json();
  assert.equal(stats.adaptive, null);
  const exported = await (await fetch(`${url}/api/users/${TRAINED}/export`, { headers: as(TRAINED) })).json();
  assert.deepEqual(exported.reminderEvents, []);
  const res = await json(await del(`${url}/api/users/${TRAINED}/data`, { confirm: 'DELETE' }, TRAINED));
  assert.deepEqual(res.body.deleted, { health: 1, reminderEvents: 0, presenceIntervals: 0 });
});
