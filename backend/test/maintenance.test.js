// Tests for the desk routes that use the database: "mark errors as fixed", "power off" (sql/004-maintenance.sql)
// and the saved positions for the Pico's return button (routes/desks.js). Run with: npm test (in backend/)
// Needs a throwaway Postgres on localhost (TEST_DATABASE_URL, see the top of users.test.js), skipped without it.
// The tables live in their own Postgres schema (maint_test). The real server runs as a child process with a fake simulator.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import pg from 'pg';
import { testDbProblem } from './testDb.js';
import { startFakeSupabase } from './fakeSupabase.js';

const DB_URL = process.env.TEST_DATABASE_URL;
const SKIP = DB_URL ? false : 'TEST_DATABASE_URL is not set (needs a throwaway Postgres on localhost)';
const SCHEMA = 'maint_test';
const KEY = 'testkey123';
const DESK = 'cd:fb:1a:53:fb:e6';
const BASE = `/api/v2/${KEY}/desks`;
const desk = {
  config: { name: 'DESK 4486', manufacturer: 'Linak' },
  state: { position_mm: 680, speed_mms: 0, status: 'Collision' },
  usage: { activationsCounter: 1, sitStandCounter: 0 },
  lastErrors: [{ time_s: 10, errorCode: 93 }, { time_s: 20, errorCode: 93 }],
};

let fake;
let child;
let url;
let admin;
let puts = 0; // position PUTs that reached the fake simulator
// as(id) logs in as that user. send() logs in as MAINT unless a test says otherwise.
const MAINT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WORKER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ADMIN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
let supabase;
const as = (id) => (id ? { cookie: supabase.loginCookie(id) } : {});

const ALL = [{ time_s: 10, errorCode: 93 }, { time_s: 20, errorCode: 93 }];
const call = (path, options) => fetch(url + path, options);
const send = (method, path, body, user = MAINT) =>
  call(path, { method, headers: { 'Content-Type': 'application/json', ...as(user) }, body: JSON.stringify(body) });

before(async () => {
  if (SKIP) return;
  const problem = testDbProblem(DB_URL);
  if (problem) throw new Error(`refusing to drop tables: ${problem}`);
  admin = new pg.Pool({ connectionString: DB_URL, options: `-c search_path=${SCHEMA}`, max: 2 });
  const setup = new pg.Client({ connectionString: DB_URL });
  await setup.connect();
  await setup.query(`drop schema if exists ${SCHEMA} cascade; create schema ${SCHEMA}`);
  await setup.end();
  await admin.query('create table desks (desk_id uuid primary key default gen_random_uuid(), manufacturer text not null, mac_address text unique)');
  await admin.query(readFileSync(new URL('../sql/004-maintenance.sql', import.meta.url), 'utf8'));
  // The login check reads the users table (only the columns it needs, this schema has no other tables)
  await admin.query(`create table users (user_id uuid primary key, name text, email text unique, role text, created_at timestamptz default now());
    insert into users (user_id, name, email, role) values
      ('${MAINT}', 'Max', 'max@x.io', 'maintenance_worker'), ('${WORKER}', 'Wes', 'wes@x.io', 'worker'), ('${ADMIN}', 'Ada', 'ada@x.io', 'admin')`);
  supabase = await startFakeSupabase();

  fake = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const reply = (code, body) => (res.writeHead(code, { 'Content-Type': 'application/json' }), res.end(JSON.stringify(body)));
      if (req.url === `${BASE}/${DESK}`) return reply(200, desk);
      if (req.url === `${BASE}/${DESK}/state` && req.method === 'GET') return reply(200, desk.state);
      if (req.url === `${BASE}/${DESK}/state` && req.method === 'PUT') return puts++, reply(200, JSON.parse(raw));
      reply(404, { error: 'not found' });
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const port = await new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port: free } = s.address();
      s.close(() => resolve(free));
    });
  });
  const dbUrl = new URL(DB_URL);
  dbUrl.searchParams.set('options', `-c search_path=${SCHEMA}`);
  child = spawn(process.execPath, ['src/server.js'], {
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: String(port), HEALTH_LOOP: '0', ENABLE_USER_ADMIN_API: '1', DATABASE_URL: dbUrl.href,
      SIMULATOR_URL: `http://127.0.0.1:${fake.address().port}`, SIMULATOR_API_KEY: KEY,
      SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: 'test-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  url = `http://127.0.0.1:${port}`;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start within 5s')), 5000);
    child.on('exit', (code) => (clearTimeout(timer), reject(new Error(`server exited early (${code})`))));
    child.stdout.on('data', (d) => String(d).includes('API listening') && (clearTimeout(timer), resolve()));
  });
});

after(async () => {
  if (SKIP) return;
  if (child.exitCode === null) await new Promise((r) => (child.once('exit', r), child.kill()));
  fake.close();
  fake.closeAllConnections?.();
  await admin.query('truncate error_fixes, desks');
  await admin.end();
  await supabase.close();
});

test('errors start open, POST errors/fixed marks them fixed and keeps them fixed', { skip: SKIP }, async () => {
  assert.deepEqual((await (await call(`/api/desks/${DESK}/errors`)).json()).map((e) => e.fixed), [false, false]);
  const res = await send('POST', `/api/desks/${DESK}/errors/fixed`, ALL);
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).map((e) => e.fixed), [true, true]);
  assert.deepEqual((await (await call(`/api/desks/${DESK}/errors`)).json()).map((e) => e.fixed), [true, true]);
  assert.deepEqual((await (await call(`/api/desks/${DESK}`)).json()).lastErrors.map((e) => e.fixed), [true, true]);
  assert.equal((await send('POST', `/api/desks/${DESK}/errors/fixed`, ALL)).status, 200); // twice is fine
  assert.equal((await admin.query('select 1 from error_fixes')).rowCount, 2);
});

test('errors/fixed for a desk the simulator does not know is 404', { skip: SKIP }, async () => {
  assert.equal((await send('POST', '/api/desks/aa:bb:cc:dd:ee:ff/errors/fixed', ALL)).status, 404);
});

test('power off makes PUT position answer 409 without moving the desk, power on allows it again', { skip: SKIP }, async () => {
  assert.equal((await (await call(`/api/desks/${DESK}`)).json()).poweredOff, false);
  assert.deepEqual(await (await send('PUT', `/api/desks/${DESK}/power`, { on: false })).json(), { on: false });
  assert.equal((await (await call(`/api/desks/${DESK}`)).json()).poweredOff, true);
  assert.equal((await (await call(`/api/desks/${DESK}/state`)).json()).poweredOff, true);
  assert.deepEqual((await admin.query('select manufacturer, powered_off from desks where mac_address = $1', [DESK])).rows, [{ manufacturer: 'Linak', powered_off: true }]);
  puts = 0;
  const blocked = await send('PUT', `/api/desks/${DESK}/position`, { position_mm: 1000 });
  assert.equal(blocked.status, 409);
  assert.deepEqual(await blocked.json(), { error: 'Desk is switched off by maintenance' });
  assert.equal(puts, 0);
  assert.equal((await send('PUT', `/api/desks/${DESK}/power`, { on: true })).status, 200);
  assert.equal((await send('PUT', `/api/desks/${DESK}/position`, { position_mm: 1000 })).status, 200);
  assert.equal(puts, 1);
});

test('PUT power needs a boolean "on" (400) and a known desk (404)', { skip: SKIP }, async () => {
  assert.equal((await send('PUT', `/api/desks/${DESK}/power`, { on: 'no' })).status, 400);
  assert.equal((await send('PUT', `/api/desks/${DESK}/power`, {})).status, 400);
  assert.equal((await send('PUT', '/api/desks/aa:bb:cc:dd:ee:ff/power', { on: false })).status, 404);
});

test('errors/fixed marks only the listed errors and rejects a bad body with 400', { skip: SKIP }, async () => {
  await admin.query('truncate error_fixes');
  for (const bad of [{}, 'x', [{ time_s: 'a', errorCode: 93 }], [{ time_s: 10 }], new Array(51).fill(ALL[0])]) {
    assert.equal((await send('POST', `/api/desks/${DESK}/errors/fixed`, bad)).status, 400, JSON.stringify(bad).slice(0, 40));
  }
  assert.equal((await admin.query('select 1 from error_fixes')).rowCount, 0);
  const res = await send('POST', `/api/desks/${DESK}/errors/fixed`, [ALL[1], { time_s: 99, errorCode: 1 }]);
  assert.deepEqual((await res.json()).map((e) => e.fixed), [false, true]); // the unknown one is ignored
  assert.equal((await admin.query('select 1 from error_fixes')).rowCount, 1);
});

test('moving is allowed when the power state cannot be read or the column is missing', { skip: SKIP }, async () => {
  await send('PUT', `/api/desks/${DESK}/power`, { on: true });
  puts = 0;
  await admin.query('alter table desks rename column powered_off to broken');
  try {
    assert.equal((await send('PUT', `/api/desks/${DESK}/position`, { position_mm: 1000 })).status, 200);
    assert.equal(puts, 1);
  } finally {
    await admin.query('alter table desks rename column broken to powered_off');
  }
  await admin.query('alter table desks drop column powered_off');
  try {
    assert.equal((await send('PUT', `/api/desks/${DESK}/position`, { position_mm: 1000 })).status, 200);
    assert.equal((await send('PUT', `/api/desks/${DESK}/power`, { on: false })).status, 503);
    assert.equal((await call(`/api/desks/${DESK}`)).status, 200);
  } finally {
    await admin.query(readFileSync(new URL('../sql/004-maintenance.sql', import.meta.url), 'utf8'));
  }
});

test('maintenance writes: 401 without a login, 403 for a worker, allowed for a maintenance worker and an admin', { skip: SKIP }, async () => {
  for (const [method, path, body] of [['POST', `/api/desks/${DESK}/errors/fixed`, ALL], ['PUT', `/api/desks/${DESK}/power`, { on: true }]]) {
    const noLogin = await send(method, path, body, null);
    assert.equal(noLogin.status, 401, `${method} ${path}`);
    assert.deepEqual(await noLogin.json(), { error: 'Unauthorized' });
    const worker = await send(method, path, body, WORKER);
    assert.equal(worker.status, 403, `${method} ${path}`);
    assert.deepEqual(await worker.json(), { error: 'Forbidden' });
    assert.equal((await send(method, path, body, MAINT)).status, 200, `${method} ${path}`);
    assert.equal((await send(method, path, body, ADMIN)).status, 200, `${method} ${path}`);
  }
  // reading a desk and moving it stay open: the Pico calls them without a login
  assert.equal((await call(`/api/desks/${DESK}/errors`)).status, 200);
  assert.equal((await send('PUT', `/api/desks/${DESK}/position`, { position_mm: 1000 }, null)).status, 200);
});

test('maintenance writes and the stuck list answer 404 when ENABLE_USER_ADMIN_API is not 1', { skip: SKIP }, async () => {
  const port = 40000 + Math.floor(Math.random() * 20000);
  const off = spawn(process.execPath, ['src/server.js'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), HEALTH_LOOP: '0', ENABLE_USER_ADMIN_API: '0', DATABASE_URL: DB_URL, SIMULATOR_URL: 'http://127.0.0.1:1', SIMULATOR_API_KEY: KEY },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  try {
    await new Promise((resolve, reject) => {
      setTimeout(() => reject(new Error('flag-off server did not start within 10s')), 10_000).unref();
      off.on('exit', (c) => reject(new Error(`exited ${c}`)));
      off.stdout.on('data', (d) => String(d).includes('API listening') && resolve());
    });
    const gated = (method, path, body) => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await gated('PUT', `/api/desks/${DESK}/power`, { on: false })).status, 404);
    assert.equal((await gated('POST', `/api/desks/${DESK}/errors/fixed`, ALL)).status, 404);
    assert.equal((await gated('GET', '/api/maintenance/stuck')).status, 404);
  } finally {
    off.kill();
  }
});

const pico = (body) => call(`/api/desks/${DESK}/position`, {
  method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Desk-Client': 'pico' }, body: JSON.stringify(body),
});
const lastHeight = async (mac) => (await admin.query('select last_height from desks where mac_address = $1', [mac])).rows[0]?.last_height;

test('a move from the website saves last_height, a move from the Pico does not', { skip: SKIP }, async () => {
  await admin.query('alter table desks add column if not exists last_height integer');
  await admin.query("insert into desks (manufacturer, mac_address) values ('Linak', $1) on conflict do nothing", [DESK]);
  await admin.query('update desks set last_height = null');
  assert.equal((await send('PUT', `/api/desks/${DESK}/position`, { position_mm: 1000 })).status, 200);
  assert.equal(await lastHeight(DESK), 1000);
  puts = 0;
  assert.equal((await pico({ position_mm: 1200 })).status, 200);
  assert.equal(puts, 1); // the Pico's move still reached the desk
  assert.equal(await lastHeight(DESK), 1000);
});

test('a move from the website works for a desk without a row, nothing is saved', { skip: SKIP }, async () => {
  await admin.query('delete from desks where mac_address = $1', [DESK]);
  assert.equal((await send('PUT', `/api/desks/${DESK}/position`, { position_mm: 1000 })).status, 200);
  assert.equal((await admin.query('select 1 from desks')).rowCount, 0);
});

test('GET saved-positions lists every desk with a MAC address and a saved height', { skip: SKIP }, async () => {
  await admin.query('truncate desks');
  await admin.query(`insert into desks (manufacturer, mac_address, last_height) values
    ('Linak', 'ee:62:5b:b8:73:1d', 1100), ('Linak', $1, 750), ('Linak', 'aa:bb:cc:dd:ee:ff', null), ('Linak', null, 900)`, [DESK]);
  const res = await call('/api/desks/saved-positions');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), [{ id: DESK, position_mm: 750 }, { id: 'ee:62:5b:b8:73:1d', position_mm: 1100 }]);
});

test('GET saved-positions is 503 when the database cannot be read', { skip: SKIP }, async () => {
  await admin.query('alter table desks rename column last_height to broken');
  try {
    const res = await call('/api/desks/saved-positions');
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: 'Database not reachable' });
  } finally {
    await admin.query('alter table desks rename column broken to last_height');
  }
});

test('the move still answers 200 when last_height cannot be written', { skip: SKIP }, async () => {
  await admin.query("insert into desks (manufacturer, mac_address) values ('Linak', $1) on conflict do nothing", [DESK]);
  await admin.query('alter table desks rename column last_height to broken');
  try {
    puts = 0;
    assert.equal((await send('PUT', `/api/desks/${DESK}/position`, { position_mm: 1000 })).status, 200);
    assert.equal(puts, 1);
  } finally {
    await admin.query('alter table desks rename column broken to last_height');
  }
});
