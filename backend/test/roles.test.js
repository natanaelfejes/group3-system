// Tests for the role checks in src/middleware/roles.js. Run with: npm test (in backend/)
// They need no database and no Supabase, so they always run (CI too):
// - a fake login step stands in for requireAuth: it copies the x-test-user header into req.user.sub
// - a fake findUser stands in for the users table
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { loadUser, requireRole, requireSelf, requireSelfInBody } from '../src/middleware/roles.js';

const ADMIN = '11111111-1111-4111-8111-111111111111';
const WORKER = '22222222-2222-4222-8222-222222222222';
const MAINTENANCE = '33333333-3333-4333-8333-333333333333';
const NOT_REGISTERED = '99999999-9999-4999-8999-999999999999';
const BROKEN_DB = '00000000-0000-4000-8000-000000000000';

const USERS = {
  [ADMIN]: { user_id: ADMIN, role: 'admin' },
  [WORKER]: { user_id: WORKER, role: 'worker' },
  [MAINTENANCE]: { user_id: MAINTENANCE, role: 'maintenance_worker' },
};

let lookups = 0;
async function findUser(claims) {
  lookups++;
  if (claims.sub === BROKEN_DB) throw new Error('connect ECONNREFUSED db.example.com:5432');
  return USERS[claims.sub] ?? null;
}

let server;
let url;

before(async () => {
  const app = express();
  app.use(express.json());
  // Fake requireAuth. x-test-role imitates the "role" claim Supabase puts in every token.
  app.use((req, _res, next) => {
    const sub = req.get('x-test-user');
    if (sub) req.user = { sub, role: req.get('x-test-role') ?? 'authenticated' };
    next();
  });
  const load = loadUser({ findUser, db: {} }); // db: anything truthy, findUser never uses it here
  app.get('/admin', load, requireRole('admin'), (req, res) => res.json({ ok: true, role: req.dbUser.role }));
  app.get('/staff', load, requireRole('admin', 'maintenance_worker'), (_req, res) => res.json({ ok: true }));
  app.get('/me', load, (req, res) => res.json({ user_id: req.dbUser.user_id }));
  app.get('/twice', load, load, (_req, res) => res.json({ ok: true }));
  app.get('/stats/:userId', load, requireSelf('userId'), (_req, res) => res.json({ ok: true }));
  app.get('/export/:userId', load, requireSelf('userId', 'admin'), (_req, res) => res.json({ ok: true }));
  app.post('/beat', load, requireSelfInBody('userId'), (_req, res) => res.json({ ok: true }));
  app.get('/forgot-load', requireRole('admin'), (_req, res) => res.json({ ok: true }));
  app.get('/forgot-load-self/:userId', requireSelf('userId'), (_req, res) => res.json({ ok: true }));
  app.get('/no-db', loadUser({ findUser, db: null }), (_req, res) => res.json({ ok: true }));
  app.use((_err, _req, res, _next) => res.status(500).json({ error: 'Internal server error' }));

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  url = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

const get = (path, user, extra = {}) =>
  fetch(url + path, { headers: user ? { 'x-test-user': user, ...extra } : extra });
const beat = (user, body) =>
  fetch(`${url}/beat`, { method: 'POST', headers: { 'x-test-user': user, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('not logged in is 401', async () => {
  const res = await get('/admin');
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'Unauthorized' });
});

test('logged in but not in the users table is 403, same message as /api/auth/me', async () => {
  const res = await get('/admin', NOT_REGISTERED);
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'No HeightHub account for this login' });
});

test('worker on an admin route is 403', async () => {
  const res = await get('/admin', WORKER);
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'Forbidden' });
});

test('admin on an admin route is 200', async () => {
  const res = await get('/admin', ADMIN);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, role: 'admin' });
});

test('a route can allow several roles', async () => {
  assert.equal((await get('/staff', ADMIN)).status, 200);
  assert.equal((await get('/staff', MAINTENANCE)).status, 200);
  assert.equal((await get('/staff', WORKER)).status, 403);
});

test('the role in the token is ignored, only the users table counts', async () => {
  // A worker whose token claims "admin" must still be refused.
  const res = await get('/admin', WORKER, { 'x-test-role': 'admin' });
  assert.equal(res.status, 403);
});

test('loadUser alone lets any registered user in and gives the route their row', async () => {
  const res = await get('/me', WORKER);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { user_id: WORKER });
  assert.equal((await get('/me', NOT_REGISTERED)).status, 403);
});

test('loadUser twice in one request looks the user up only once', async () => {
  const before = lookups;
  assert.equal((await get('/twice', WORKER)).status, 200);
  assert.equal(lookups - before, 1);
});

test('requireSelf: own id 200 (any letter case), somebody else 403, not a uuid goes on to the route', async () => {
  assert.equal((await get(`/stats/${WORKER}`, WORKER)).status, 200);
  assert.equal((await get(`/stats/${WORKER.toUpperCase()}`, WORKER)).status, 200);
  assert.equal((await get(`/stats/${ADMIN}`, WORKER)).status, 403);
  assert.equal((await get(`/stats/${WORKER}`, ADMIN)).status, 403); // admin is not allowed unless the rule says so
  assert.equal((await get('/stats/not-a-uuid', WORKER)).status, 200); // the real route answers 400 itself
});

test('requireSelf with extra roles: admin may read anybody, a maintenance worker may not', async () => {
  assert.equal((await get(`/export/${WORKER}`, ADMIN)).status, 200);
  assert.equal((await get(`/export/${WORKER}`, MAINTENANCE)).status, 403);
  assert.equal((await get(`/export/${MAINTENANCE}`, MAINTENANCE)).status, 200);
});

test('requireSelfInBody: own userId 200, somebody else 403', async () => {
  assert.equal((await beat(WORKER, { userId: WORKER })).status, 200);
  assert.equal((await beat(WORKER, { userId: WORKER.toUpperCase() })).status, 200);
  assert.equal((await beat(WORKER, { userId: ADMIN })).status, 403);
});

test('database error is 503 without the database host in the answer', async () => {
  const res = await get('/admin', BROKEN_DB);
  assert.equal(res.status, 503);
  const text = await res.text();
  assert.deepEqual(JSON.parse(text), { error: 'Database not reachable' });
  assert.ok(!text.includes('db.example.com'));
});

test('no database configured is 503', async () => {
  const res = await get('/no-db', WORKER);
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: 'Database not configured' });
});

test('requireRole or requireSelf without loadUser fails closed (500), even for an admin', async () => {
  assert.equal((await get('/forgot-load', ADMIN)).status, 500);
  assert.equal((await get(`/forgot-load-self/${ADMIN}`, ADMIN)).status, 500);
});

test('unknown or missing roles crash at start-up', () => {
  assert.throws(() => requireRole('admn'), /unknown role/);
  assert.throws(() => requireRole('cleaner'), /unknown role/); // dropped from scope
  assert.throws(() => requireRole(), /at least one role/);
  assert.throws(() => requireSelf('userId', 'superuser'), /unknown role/);
});
