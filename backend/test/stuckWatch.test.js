// The stuck watch (services/stuckWatch.js) and GET /api/maintenance/stuck.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createStuckWatch } from '../src/services/stuckWatch.js';
import { maintenanceRouter } from '../src/routes/maintenance.js';

const noWait = async () => {};

test('stuck watch: flags a desk that missed the target, clears it when a later move arrives', async () => {
  let pos = 800;
  const watch = createStuckWatch(async () => pos, noWait);
  await watch.watch('aa:bb:cc:dd:ee:01', 700, 1000);
  assert.deepEqual(watch.list().map((s) => s.mac), ['aa:bb:cc:dd:ee:01']);
  pos = 1000;
  await watch.watch('aa:bb:cc:dd:ee:01', 800, 1000);
  assert.deepEqual(watch.list(), []);
  await watch.watch('aa:bb:cc:dd:ee:02', 700, 1000); // reads 1000: arrived
  assert.deepEqual(watch.list(), []);
});

test('stuck watch: a second move to the same desk cancels the first watch', async () => {
  const waits = [];
  const wait = () => new Promise((resolve) => waits.push(resolve));
  let pos = 800; // desk is mid-way for A's check
  const watch = createStuckWatch(async () => pos, wait);
  const a = watch.watch('aa:bb:cc:dd:ee:01', 700, 1000);
  const b = watch.watch('aa:bb:cc:dd:ee:01', 800, 1000);
  waits[0](); // A wakes up first and sees the desk short of 1000
  await a;
  assert.deepEqual(watch.list(), []);
  pos = 1000;
  waits[1]();
  await b;
  assert.deepEqual(watch.list(), []);
});

const MAC1 = 'aa:bb:cc:dd:ee:01';
const listen = (app) => new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const appWith = (opts) => express().use('/api', maintenanceRouter(opts));

test('GET /api/maintenance/stuck: 404 unless the admin API is on', async () => {
  const s = await listen(appWith({ adminApi: false, stuck: createStuckWatch(async () => 0) }));
  const res = await fetch(`http://127.0.0.1:${s.address().port}/api/maintenance/stuck`);
  s.close();
  assert.equal(res.status, 404);
});

test('GET /api/maintenance/stuck: lists the desks that stopped short of their target', async () => {
  const stuck = createStuckWatch(async () => 800, noWait);
  const s = await listen(appWith({ adminApi: true, stuck }));
  const base = `http://127.0.0.1:${s.address().port}`;
  assert.deepEqual(await (await fetch(`${base}/api/maintenance/stuck`)).json(), []);
  await stuck.watch(MAC1, 700, 1000);
  const body = await (await fetch(`${base}/api/maintenance/stuck`)).json();
  s.close();
  assert.deepEqual(body, [{ mac: MAC1, name: null, reason: 'Did not reach 1000 mm, stopped at 800 mm' }]);
});
