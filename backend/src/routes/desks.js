import { Router } from 'express';
import * as simulator from '../services/deskSimulatorClient.js';
import { createStuckWatch } from '../services/stuckWatch.js';
import { pool } from '../db.js';
import { getFixedKeys, markFixed, isPoweredOff, setPoweredOff } from '../repositories/maintenance.js';

// ===== Desk endpoints: /api/desks/... =====
// The Pico W and the website call these.
// We don't check the desk id or position here. The simulator functions do that.
// Every route catches its errors and passes them on with next(err).
// IMPORTANT: next(err) makes Express skip all normal routes and jump straight to the
// error handler at the bottom of server.js (the function with 4 parameters: err, req, res, next).
// That handler picks the status code (400, 404, 502, 503 or 500) and sends {"error": "..."},
// so the routes don't have to. A catch block must always call next(err), otherwise the request hangs.
export const desksRouter = Router();

// Desks that did not reach their last target in time, read by GET /api/maintenance/anomalies.
export const stuckWatch = createStuckWatch(async (mac) => (await simulator.getDeskState(mac)).position_mm);

// Maintenance data (backend/sql/004-maintenance.sql) must never break the desks themselves: without a database or
// before the SQL file was run, reads fall back to "nothing fixed, switched on". Writes answer 503 instead.
const readOr = async (fallback, fn) => {
  try {
    return await fn();
  } catch (err) {
    console.error(`Maintenance data not available: ${err.message || err.code}`);
    return fallback;
  }
};
const poweredOff = (id) => readOr(false, () => isPoweredOff(id));
const withFixed = async (id, errors) => {
  const fixed = await readOr(new Set(), () => getFixedKeys(id));
  return (errors ?? []).map((e) => ({ ...e, fixed: fixed.has(`${e.errorCode}:${Number(e.time_s)}`) }));
};

// List all desk ids
desksRouter.get('/', async (_req, res, next) => {
  try {
    res.json(await simulator.listDeskIds());
  } catch (err) {
    next(err);
  }
});

// Everything about one desk
desksRouter.get('/:deskId', async (req, res, next) => {
  try {
    const id = req.params.deskId;
    const desk = await simulator.getDesk(id);
    res.json({ id, ...desk, lastErrors: desk.lastErrors && (await withFixed(id, desk.lastErrors)), poweredOff: await poweredOff(id) });
  } catch (err) {
    next(err);
  }
});

// Name and manufacturer
desksRouter.get('/:deskId/config', async (req, res, next) => {
  try {
    res.json(await simulator.getDeskConfig(req.params.deskId));
  } catch (err) {
    next(err);
  }
});

// Height, speed and status
desksRouter.get('/:deskId/state', async (req, res, next) => {
  try {
    const state = await simulator.getDeskState(req.params.deskId);
    res.json({ ...state, poweredOff: await poweredOff(req.params.deskId) });
  } catch (err) {
    next(err);
  }
});

// Usage counters
desksRouter.get('/:deskId/usage', async (req, res, next) => {
  try {
    res.json(await simulator.getDeskUsage(req.params.deskId));
  } catch (err) {
    next(err);
  }
});

// Last errors
desksRouter.get('/:deskId/errors', async (req, res, next) => {
  try {
    res.json(await withFixed(req.params.deskId, await simulator.getDeskErrors(req.params.deskId)));
  } catch (err) {
    next(err);
  }
});

// Maintenance: mark every error the desk reports right now as fixed. Answers with the errors, each with fixed: true.
desksRouter.post('/:deskId/errors/fixed', async (req, res, next) => {
  try {
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    const id = req.params.deskId;
    const errors = await simulator.getDeskErrors(id);
    await markFixed(id, errors);
    res.json(await withFixed(id, errors));
  } catch (err) {
    next(err);
  }
});

// Maintenance: switch a desk off or on. Send {"on": false}. While it is off, PUT position answers 409.
desksRouter.put('/:deskId/power', async (req, res, next) => {
  try {
    if (typeof req.body?.on !== 'boolean') throw new RangeError('on must be true or false, e.g. {"on": false}');
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    const id = req.params.deskId;
    await simulator.getDeskState(id); // 400 for a bad id, 404 for an unknown desk
    await setPoweredOff(id, !req.body.on);
    res.json({ on: req.body.on });
  } catch (err) {
    next(err);
  }
});

// IMPORTANT: move a desk. Send JSON like {"position_mm": 1000}
// Answers with the height the desk will actually go to.
desksRouter.put('/:deskId/position', async (req, res, next) => {
  try {
    const id = req.params.deskId;
    if (await poweredOff(id)) return res.status(409).json({ error: 'Desk is switched off by maintenance' });
    const startMm = await simulator.getDeskState(id).then((s) => s.position_mm, () => null); // best effort, for the stuck check
    const accepted = await simulator.setDeskPosition(id, req.body?.position_mm);
    if (Number.isFinite(startMm)) stuckWatch.watch(id.toLowerCase(), startMm, accepted);
    res.json({ position_mm: accepted });
  } catch (err) {
    next(err);
  }
});
