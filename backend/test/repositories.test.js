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
const NO_SUCH_ROW = { code: '23503' }; // foreign key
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

// Without a database
test('without DATABASE_URL the functions say the database is not configured', { skip: !!process.env.DATABASE_URL }, async () => {
  await assert.rejects(users.getAllUsers(), /Database not configured/);
  await assert.rejects(presets.createPreset({ user_id: MISSING, position_name: 'Sit', value: 70 }), /Database not configured/);
});

// users
dbTest('deleting the login account deletes the user and everything that is theirs', async () => {
  const amy = await addUser('Amy');
  const desk = (await db.query(`insert into desks (manufacturer, user_id) values ('Linak', $1) returning *`, [amy.user_id])).rows[0];
  await presets.createPreset({ user_id: amy.user_id, position_name: 'Sit', value: 70 }, db);
  await health.recordPositionAt(amy.user_id, 'sitting', new Date(), null, db);
  await db.query('delete from auth.users where id = $1', [amy.user_id]);
  const count = async (table) => (await db.query(`select count(*)::int as n from ${table}`)).rows[0].n;
  assert.deepEqual([await count('users'), await count('presets'), await count('health')], [0, 0, 0]);
  assert.equal((await db.query('select user_id from desks where desk_id = $1', [desk.desk_id])).rows[0].user_id, null); // desk is kept, just free
});

// presets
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

dbTest('presets: value must be 50 to 160, user must exist', async () => {
  const amy = await addUser('Amy');
  for (const value of [49, 161]) {
    await assert.rejects(presets.createPreset({ user_id: amy.user_id, position_name: 'X', value }, db), CHECK_FAILED);
  }
  await presets.createPreset({ user_id: amy.user_id, position_name: 'Low', value: 50 }, db);
  await presets.createPreset({ user_id: amy.user_id, position_name: 'High', value: 160 }, db);
  await assert.rejects(presets.createPreset({ user_id: MISSING, position_name: 'X', value: 70 }, db), NO_SUCH_ROW);
});

// routines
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
  const kept = await routines.updateRoutine(r.routine_id, { sit_minutes: undefined }, db);
  assert.equal(kept.sit_minutes, r.sit_minutes); // undefined keeps the value
  assert.equal(await routines.updateRoutine(MISSING, { sit_minutes: 1 }, db), null);
  assert.equal(await routines.updateRoutine(MISSING, { sitting_preset_id: sit.preset_id }, db), null);

  assert.equal(await routines.deleteRoutine(r.routine_id, db), true);
  assert.equal(await routines.getRoutineById(r.routine_id, db), null);
});

dbTest('routines: another user\'s preset or a missing preset is refused', async () => {
  const { amy, sit } = await amyWithPresets();
  const bob = await addUser('Bob');
  const bobs = await presets.createPreset({ user_id: bob.user_id, position_name: 'Sit', value: 80 }, db);

  await assert.rejects(
    routines.createRoutine(routine(amy.user_id, 'R', { sitting_preset_id: bobs.preset_id }), db),
    routines.PresetNotOwnedError,
  );
  await assert.rejects(
    routines.createRoutine(routine(amy.user_id, 'R', { standing_preset_id: MISSING }), db),
    routines.PresetNotOwnedError,
  );
  const r = await routines.createRoutine(routine(amy.user_id, 'R', { sitting_preset_id: sit.preset_id, standing_preset_id: sit.preset_id }), db);
  await assert.rejects(routines.updateRoutine(r.routine_id, { standing_preset_id: bobs.preset_id }, db), routines.PresetNotOwnedError);
  assert.equal((await routines.getRoutineById(r.routine_id, db)).standing_preset_id, sit.preset_id);
});

dbTest('routines: duplicate name per user, minutes must be positive, is_active not settable directly (a new routine is off)', async () => {
  const amy = await addUser('Amy');
  const bob = await addUser('Bob');
  await routines.createRoutine(routine(amy.user_id, 'Workday'), db);
  await assert.rejects(routines.createRoutine(routine(amy.user_id, 'Workday'), db), DUPLICATE);
  await routines.createRoutine(routine(bob.user_id, 'Workday'), db); // other user, same name is fine
  await assert.rejects(routines.createRoutine(routine(amy.user_id, 'Zero', { sit_minutes: 0 }), db), CHECK_FAILED);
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

dbTest('routines: switching at the same time for one user leaves exactly one active', async () => {
  const amy = await addUser('Amy');
  const list = await Promise.all(['A', 'B', 'C'].map((n) => routines.createRoutine(routine(amy.user_id, n), db)));
  await Promise.all(list.map((r) => routines.setActiveRoutine(r.routine_id, db)));
  const active = (await routines.getRoutinesByUser(amy.user_id, db)).filter((r) => r.is_active);
  assert.equal(active.length, 1);
});

dbTest('routines: deleting a preset keeps the routine, without that preset', async () => {
  const { amy, sit, stand } = await amyWithPresets();
  const r = await routines.createRoutine(
    routine(amy.user_id, 'R', { sitting_preset_id: sit.preset_id, standing_preset_id: stand.preset_id }),
    db,
  );
  await presets.deletePreset(sit.preset_id, db);
  const after = await routines.getRoutineById(r.routine_id, db);
  assert.deepEqual([after.sitting_preset_id, after.standing_preset_id], [null, stand.preset_id]);
});

// health
dbTest('health: height_mm is stored, an out-of-range height is stored as null, heights are listed newest first', async () => {
  const amy = await addUser();
  await health.recordPositionAt(amy.user_id, 'sitting', '2026-11-01T08:00Z', 742.4, db);
  await health.recordPositionAt(amy.user_id, 'standing', '2026-11-01T09:00Z', 1105, db);
  await health.recordPositionAt(amy.user_id, 'sitting', '2026-11-01T10:00Z', 99999, db); // the column would refuse it
  await health.recordPositionAt(amy.user_id, 'standing', '2026-11-01T11:00Z', undefined, db); // no height
  assert.deepEqual((await db.query('select height_mm from health where user_id = $1 order by recorded_at desc', [amy.user_id])).rows.map((r) => r.height_mm), [null, null, 1105, 742]);
  assert.deepEqual(await health.getRecentHeights(amy.user_id, 50, db).then((r) => r.map((x) => x.height_mm)), [1105, 742]);
  assert.equal((await health.getRecentHeights(amy.user_id, 1, db)).length, 1);
  assert.deepEqual((await health.getHeightsSince(amy.user_id, '2026-11-01T08:30Z', db)).map(({ position, height_mm }) => ({ position, height_mm })), [{ position: 'standing', height_mm: 1105 }]);
  await assert.rejects(db.query(`insert into health (user_id, position, height_mm) values ($1, 'sitting', 1500)`, [amy.user_id]), CHECK_FAILED);
});

dbTest('health: before the height migration recordPositionAt retries without height_mm and warns once', async () => {
  const old = new pg.Pool({ connectionString: DB_URL, options: '-c search_path=repo_old_test', max: 1 });
  const warnings = [];
  const warn = console.warn;
  console.warn = (m) => warnings.push(m);
  try {
    await db.query('drop schema if exists repo_old_test cascade; create schema repo_old_test');
    await old.query("create table health (user_id uuid not null, position text not null, recorded_at timestamptz not null default now())");
    const id = '99999999-9999-4999-8999-999999999991';
    const a = await health.recordPositionAt(id, 'sitting', '2026-11-01T08:00Z', 742, old);
    await health.recordPositionAt(id, 'standing', '2026-11-01T09:00Z', 1105, old);
    assert.equal(a.position, 'sitting');
    assert.equal((await old.query('select count(*)::int as n from health')).rows[0].n, 2);
    assert.equal(warnings.length, 1);
    // another error is not swallowed
    await assert.rejects(health.recordPositionAt(id, 'sitting', 'not a date', 700, old), { code: '22007' });
  } finally {
    console.warn = warn;
    await old.end();
    await db.query('drop schema if exists repo_old_test cascade');
  }
});
