// Tests for the table functions in src/repositories/. Run with: npm test (in backend/)
// Like users.test.js they need a throwaway Postgres on localhost whose name ends in _test, set in
// TEST_DATABASE_URL (see the top of users.test.js), and they are skipped without it.
// They build the real tables from test/schema.sql in their own Postgres schema (repo_test), so they don't
// clash with users.test.js, which runs at the same time on the same database. auth.users is a stand-in
// for Supabase's login table.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { testDbProblem } from './testDb.js';
import * as users from '../src/repositories/users.js';
import * as desks from '../src/repositories/desks.js';
import * as presets from '../src/repositories/presets.js';
import * as routines from '../src/repositories/routines.js';
import * as health from '../src/repositories/health.js';

const DB_URL = process.env.TEST_DATABASE_URL;
const SKIP = DB_URL ? false : 'TEST_DATABASE_URL is not set (needs a throwaway Postgres on localhost)';
const dbTest = (name, fn) => test(name, { skip: SKIP }, fn);
const SCHEMA = 'repo_test';
const MISSING = '99999999-9999-4999-8999-999999999999';

let db; // pool whose search_path is repo_test, passed as the last argument of every function

// pg error codes
const DUPLICATE = { code: '23505' };
const CHECK_FAILED = { code: '23514' };

before(async () => {
  if (SKIP) return;
  const problem = testDbProblem(DB_URL);
  if (problem) throw new Error(`refusing to drop tables: ${problem}`);
  const admin = new pg.Client({ connectionString: DB_URL });
  await admin.connect();
  try {
    await admin.query(`
      drop schema if exists ${SCHEMA} cascade;
      create schema ${SCHEMA};
      create schema if not exists auth;
      create table if not exists auth.users (id uuid primary key default gen_random_uuid());
    `);
  } finally {
    await admin.end();
  }
  db = new pg.Pool({ connectionString: DB_URL, options: `-c search_path=${SCHEMA}`, max: 3 });
  await db.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
});

beforeEach(async () => {
  if (SKIP) return;
  // auth.users -> users -> every other table, all through cascading foreign keys
  await db.query('truncate auth.users, desks cascade');
});

after(async () => {
  await db?.end();
});

// A login account plus its users row, like an admin creating someone once login works.
async function addUser(name = 'Amy', role = 'worker') {
  const { rows } = await db.query('insert into auth.users default values returning id');
  return users.createUser({ user_id: rows[0].id, name, email: `${name.toLowerCase()}@x.dk`, role }, db);
}

// ===== Without a database =====

test('without DATABASE_URL the functions say the database is not configured', { skip: !!process.env.DATABASE_URL }, async () => {
  await assert.rejects(users.getAllUsers(), /Database not configured/);
  await assert.rejects(presets.createPreset({ user_id: MISSING, position_name: 'Sit', value: 700 }), /Database not configured/);
});

// ===== users =====

dbTest('users: create, get, update, delete', async () => {
  const zed = await addUser('Zed', 'admin');
  const amy = await addUser('Amy');
  assert.deepEqual([amy.name, amy.email, amy.role], ['Amy', 'amy@x.dk', 'worker']);
  assert.ok(amy.created_at instanceof Date);

  assert.deepEqual((await users.getAllUsers(db)).map((u) => u.name), ['Amy', 'Zed']);
  assert.equal((await users.getUserById(zed.user_id, db)).role, 'admin');
  assert.equal((await users.getUserByEmail('AMY@X.DK', db)).user_id, amy.user_id);
  assert.equal(await users.getUserById(MISSING, db), null);

  const changed = await users.updateUser(amy.user_id, { role: 'maintenance_worker' }, db);
  assert.deepEqual([changed.role, changed.name], ['maintenance_worker', 'Amy']);
  assert.equal(await users.updateUser(MISSING, { name: 'X' }, db), null);

  assert.equal(await users.deleteUser(amy.user_id, db), true);
  assert.equal(await users.deleteUser(amy.user_id, db), false);
  assert.equal((await users.getAllUsers(db)).length, 1);
});

// ===== desks =====

dbTest('desks: create, find by MAC (any case) and by user, update, delete', async () => {
  const amy = await addUser('Amy');
  const desk = await desks.createDesk({ manufacturer: 'Linak', mac_address: 'CD:FB:1A:53:FB:E6' }, db);
  assert.equal(desk.mac_address, 'cd:fb:1a:53:fb:e6');
  assert.equal(desk.user_id, null);
  assert.equal((await desks.getDeskByMac('Cd:Fb:1a:53:fB:e6', db)).desk_id, desk.desk_id);
  assert.equal(await desks.getDeskByMac('00:00:00:00:00:00', db), null);

  await desks.updateDesk(desk.desk_id, { user_id: amy.user_id, last_height: 1000 }, db);
  const mine = await desks.getDeskByUser(amy.user_id, db);
  assert.deepEqual([mine.desk_id, mine.last_height], [desk.desk_id, 1000]);

  assert.equal((await desks.updateDesk(desk.desk_id, { user_id: null }, db)).user_id, null);
  assert.equal(await desks.getDeskByUser(amy.user_id, db), null);

  await desks.createDesk({ manufacturer: 'Flexispot' }, db); // MAC is optional for now
  assert.equal((await desks.getAllDesks(db)).length, 2);
  assert.equal(await desks.deleteDesk(desk.desk_id, db), true);
  assert.equal((await desks.getAllDesks(db)).length, 1);
});

// ===== presets =====

dbTest('presets: create, list per user ordered by height, update, delete', async () => {
  const amy = await addUser('Amy');
  const bob = await addUser('Bob');
  const stand = await presets.createPreset({ user_id: amy.user_id, position_name: 'Stand', value: 1100 }, db);
  await presets.createPreset({ user_id: amy.user_id, position_name: 'Sit', value: 720 }, db);
  await presets.createPreset({ user_id: bob.user_id, position_name: 'Sit', value: 750 }, db);

  assert.deepEqual((await presets.getPresetsByUser(amy.user_id, db)).map((p) => p.value), [720, 1100]);
  assert.equal((await presets.getAllPresets(db)).length, 3);

  const changed = await presets.updatePreset(stand.preset_id, { value: 1150 }, db);
  assert.deepEqual([changed.value, changed.position_name], [1150, 'Stand']);
  assert.equal((await presets.getPresetById(stand.preset_id, db)).value, 1150);
  await assert.rejects(presets.updatePreset(stand.preset_id, { user_id: bob.user_id }, db), /unknown column/);

  assert.equal(await presets.deletePreset(stand.preset_id, db), true);
  assert.equal(await presets.getPresetById(stand.preset_id, db), null);
});

// ===== routines =====

async function amyWithPresets() {
  const amy = await addUser('Amy');
  const sit = await presets.createPreset({ user_id: amy.user_id, position_name: 'Sit', value: 720 }, db);
  const stand = await presets.createPreset({ user_id: amy.user_id, position_name: 'Stand', value: 1100 }, db);
  return { amy, sit, stand };
}

const routine = (userId, name, extra = {}) => ({ user_id: userId, routine_name: name, sit_minutes: 45, stand_minutes: 15, ...extra });

dbTest('routines: create, get, update, delete', async () => {
  const { amy, sit, stand } = await amyWithPresets();
  const r = await routines.createRoutine(
    routine(amy.user_id, 'Workday', { sitting_preset_id: sit.preset_id, standing_preset_id: stand.preset_id }),
    db,
  );
  assert.deepEqual([r.routine_name, r.sit_minutes, r.stand_minutes, r.is_active], ['Workday', 45, 15, false]);
  assert.equal(r.sitting_preset_id, sit.preset_id);

  await routines.createRoutine(routine(amy.user_id, 'No presets'), db);
  assert.deepEqual((await routines.getRoutinesByUser(amy.user_id, db)).map((x) => x.routine_name), ['Workday', 'No presets']);
  assert.equal((await routines.getAllRoutines(db)).length, 2);

  const changed = await routines.updateRoutine(r.routine_id, { stand_minutes: 20, standing_preset_id: null }, db);
  assert.deepEqual([changed.stand_minutes, changed.standing_preset_id, changed.sit_minutes], [20, null, 45]);
  assert.equal(await routines.updateRoutine(MISSING, { sit_minutes: 1 }, db), null);
  assert.equal(await routines.updateRoutine(MISSING, { sitting_preset_id: sit.preset_id }, db), null);

  assert.equal(await routines.deleteRoutine(r.routine_id, db), true);
  assert.equal(await routines.getRoutineById(r.routine_id, db), null);
});

dbTest('routines: only one active per user, setActiveRoutine switches', async () => {
  const amy = await addUser('Amy');
  const bob = await addUser('Bob');
  const a = await routines.createRoutine(routine(amy.user_id, 'A'), db);
  const b = await routines.createRoutine(routine(amy.user_id, 'B'), db);
  const bobs = await routines.createRoutine(routine(bob.user_id, 'A'), db);
  assert.equal(await routines.getActiveRoutine(amy.user_id, db), null);

  assert.equal((await routines.setActiveRoutine(a.routine_id, db)).is_active, true);
  await routines.setActiveRoutine(bobs.routine_id, db);
  await routines.setActiveRoutine(b.routine_id, db);
  assert.equal((await routines.getActiveRoutine(amy.user_id, db)).routine_id, b.routine_id);
  assert.equal((await routines.getRoutineById(a.routine_id, db)).is_active, false);
  assert.equal((await routines.getActiveRoutine(bob.user_id, db)).routine_id, bobs.routine_id); // Bob untouched

  // setting the same one again is fine
  assert.equal((await routines.setActiveRoutine(b.routine_id, db)).is_active, true);
  assert.equal(await routines.setActiveRoutine(MISSING, db), null);

  // the database itself refuses a second active routine
  await assert.rejects(db.query('update routines set is_active = true where routine_id = $1', [a.routine_id]), DUPLICATE);

  assert.equal((await routines.deactivateRoutine(b.routine_id, db)).is_active, false);
  assert.equal(await routines.getActiveRoutine(amy.user_id, db), null);
  assert.equal(await routines.deactivateRoutine(MISSING, db), null);
});

// ===== health =====

dbTest('health: record, list newest first, filter by time', async () => {
  const amy = await addUser('Amy');
  const bob = await addUser('Bob');
  const row = await health.recordPosition(amy.user_id, 'standing', db);
  assert.equal(row.position, 'standing');
  assert.ok(row.recorded_at instanceof Date);

  await db.query('truncate health');
  await db.query(
    `insert into health (user_id, position, recorded_at) values
       ($1, 'sitting', '2026-11-01T08:00Z'), ($1, 'standing', '2026-11-01T09:00Z'),
       ($1, 'sitting', '2026-11-02T08:00Z'), ($2, 'sitting', '2026-11-01T08:30Z')`,
    [amy.user_id, bob.user_id],
  );
  const times = (list) => list.map((h) => h.recorded_at.toISOString());
  assert.deepEqual(times(await health.getHealthByUser(amy.user_id, {}, db)), [
    '2026-11-02T08:00:00.000Z',
    '2026-11-01T09:00:00.000Z',
    '2026-11-01T08:00:00.000Z',
  ]);
  const nov1 = await health.getHealthByUser(amy.user_id, { from: '2026-11-01T08:00Z', to: new Date('2026-11-01T09:00Z') }, db);
  assert.deepEqual(times(nov1), ['2026-11-01T09:00:00.000Z', '2026-11-01T08:00:00.000Z']);
  assert.equal((await health.getAllHealth(db)).length, 4);
  await assert.rejects(health.recordPosition(amy.user_id, 'lying', db), CHECK_FAILED);
});
