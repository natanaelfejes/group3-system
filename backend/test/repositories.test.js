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
  return (await db.query('insert into users (user_id, name, email, role) values ($1, $2, $3, $4) returning *', [rows[0].id, name, `${name.toLowerCase()}@x.dk`, role])).rows[0];
}

// ===== Without a database =====

test('without DATABASE_URL the functions say the database is not configured', { skip: !!process.env.DATABASE_URL }, async () => {
  await assert.rejects(users.getAllUsers(), /Database not configured/);
  await assert.rejects(presets.createPreset({ user_id: MISSING, position_name: 'Sit', value: 70 }), /Database not configured/);
});

// ===== presets =====

dbTest('presets: create, list per user ordered by height, update, delete', async () => {
  const amy = await addUser('Amy');
  const bob = await addUser('Bob');
  const stand = await presets.createPreset({ user_id: amy.user_id, position_name: 'Stand', value: 110 }, db);
  await presets.createPreset({ user_id: amy.user_id, position_name: 'Sit', value: 72 }, db);
  await presets.createPreset({ user_id: bob.user_id, position_name: 'Sit', value: 75 }, db);

  assert.deepEqual((await presets.getPresetsByUser(amy.user_id, db)).map((p) => p.value), [72, 110]);

  const changed = await presets.updatePreset(stand.preset_id, { value: 115 }, db);
  assert.deepEqual([changed.value, changed.position_name], [115, 'Stand']);
  assert.equal((await presets.getPresetById(stand.preset_id, db)).value, 115);

  assert.equal(await presets.deletePreset(stand.preset_id, db), true);
  assert.equal(await presets.getPresetById(stand.preset_id, db), null);
});

// ===== routines =====

async function amyWithPresets() {
  const amy = await addUser('Amy');
  const sit = await presets.createPreset({ user_id: amy.user_id, position_name: 'Sit', value: 72 }, db);
  const stand = await presets.createPreset({ user_id: amy.user_id, position_name: 'Stand', value: 110 }, db);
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

dbTest('health: record a position, the database refuses an unknown one', async () => {
  const amy = await addUser('Amy');
  const row = await health.recordPositionAt(amy.user_id, 'standing', new Date(), null, db);
  assert.equal(row.position, 'standing');
  assert.ok(row.recorded_at instanceof Date);
  await assert.rejects(health.recordPositionAt(amy.user_id, 'lying', new Date(), null, db), CHECK_FAILED);
});
