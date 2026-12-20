import { Router } from 'express';
import { pool } from '../db.js';
import { UUID } from '../repositories/helpers.js';
import { requireAuth, sessionUserRow } from './auth.js';
import { MAX_POSITION_MM, MIN_POSITION_MM } from '../services/deskSimulatorClient.js';
import * as presets from '../repositories/presets.js';
import * as routines from '../repositories/routines.js';

// ===== /api/presets and /api/routines =====
// The logged-in person's own presets and routines. The user id always comes from the session, never from the
// request: a row of another user answers 404, the same as a row that does not exist.
// Bad input throws RangeError, which server.js answers with 400.

const MIN_CM = MIN_POSITION_MM / 10; // a preset is a desk height, so the desk's range (68-132 cm), inside the table's 50-160
const MAX_CM = MAX_POSITION_MM / 10;
const MAX_NAME = 100;
const MAX_MINUTES = 1440;
// Count then insert: two creates at the same moment can pass the cap by one. A trigger would close that if it ever matters.
const MAX_ROWS = 50; // per user, for presets and for routines

const name = (v, field) => {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > MAX_NAME) throw new RangeError(`${field} must be text of 1 to ${MAX_NAME} characters`);
  return v.trim();
};
const int = (v, field, min, max) => {
  if (!Number.isInteger(v) || v < min || v > max) throw new RangeError(`${field} must be a whole number from ${min} to ${max}`);
  return v;
};
const presetRef = (v, field) => {
  if (v !== null && !(typeof v === 'string' && UUID.test(v))) throw new RangeError(`${field} must be a preset id or null`);
  return v;
};

const PRESET_FIELDS = {
  position_name: (v) => name(v, 'position_name'),
  value: (v) => int(v, 'value', MIN_CM, MAX_CM),
};
const ROUTINE_FIELDS = {
  routine_name: (v) => name(v, 'routine_name'),
  sit_minutes: (v) => int(v, 'sit_minutes', 1, MAX_MINUTES),
  stand_minutes: (v) => int(v, 'stand_minutes', 1, MAX_MINUTES),
  sitting_preset_id: (v) => presetRef(v, 'sitting_preset_id'),
  standing_preset_id: (v) => presetRef(v, 'standing_preset_id'),
};

// Checks the body against fields. A create needs every required field, an update at least one field.
function parse(body, fields, required) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new RangeError('Send a JSON object');
  const unknown = Object.keys(body).filter((key) => !(key in fields));
  if (unknown.length) throw new RangeError(`Unknown field(s): ${unknown.join(', ')}`);
  const out = {};
  for (const [key, check] of Object.entries(fields)) if (body[key] !== undefined) out[key] = check(body[key]);
  const missing = required ? required.filter((key) => !(key in out)) : Object.keys(out).length ? [] : ['at least one field'];
  if (missing.length) throw new RangeError(`Missing: ${missing.join(', ')}`);
  return out;
}

export function presetsRoutinesRouter() {
  const router = Router();
  const notFound = (res) => res.status(404).json({ error: 'Not found' });

  // Login, then our users row for it (req.userId)
  const own = [
    requireAuth,
    async (req, res, next) => {
      res.setHeader('Cache-Control', 'private, no-store');
      if (!pool) return res.status(503).json({ error: 'Database not configured' });
      let row;
      try {
        row = await sessionUserRow(req.user);
      } catch (err) {
        console.error(`Presets/routines user lookup error: ${err.message || err.code}`); // message only: pg's detail can hold row values
        return res.status(503).json({ error: 'Database not reachable' });
      }
      if (!row) return res.status(403).json({ error: 'No HeightHub account for this login' });
      req.userId = row.user_id;
      next();
    },
  ];
  router.use(['/presets', '/routines'], own);

  // The row with this id if the logged-in person owns it, else null
  const owned = async (get, req) => {
    if (!UUID.test(req.params.id)) return null;
    const row = await get(req.params.id);
    return row?.user_id === req.userId ? row : null;
  };

  router.get('/presets', async (req, res) => res.json(await presets.getPresetsByUser(req.userId)));

  // 409 once the user has MAX_ROWS rows in the table (presets or routines: fixed names, never from the request)
  const full = async (table, req, res) => {
    const { n } = (await pool.query(`select count(*)::int as n from ${table} where user_id = $1`, [req.userId])).rows[0];
    if (n < MAX_ROWS) return false;
    res.status(409).json({ error: `You can have at most ${MAX_ROWS} ${table}. Delete one first.` });
    return true;
  };

  router.post('/presets', async (req, res) => {
    const data = parse(req.body, PRESET_FIELDS, Object.keys(PRESET_FIELDS));
    if (await full('presets', req, res)) return;
    res.status(201).json(await presets.createPreset({ ...data, user_id: req.userId }));
  });

  router.patch('/presets/:id', async (req, res) => {
    const changes = parse(req.body, PRESET_FIELDS);
    if (!(await owned(presets.getPresetById, req))) return notFound(res);
    res.json(await presets.updatePreset(req.params.id, changes));
  });

  // Routines that used it keep running without that preset (on delete set null)
  router.delete('/presets/:id', async (req, res) => {
    if (!(await owned(presets.getPresetById, req))) return notFound(res);
    await presets.deletePreset(req.params.id);
    res.sendStatus(204);
  });

  router.get('/routines', async (req, res) => res.json(await routines.getRoutinesByUser(req.userId)));

  // New routines are off; turn one on with POST /routines/:id/activate
  router.post('/routines', async (req, res) => {
    const data = parse(req.body, ROUTINE_FIELDS, ['routine_name', 'sit_minutes', 'stand_minutes']);
    if (await full('routines', req, res)) return;
    res.status(201).json(await routines.createRoutine({ ...data, user_id: req.userId }));
  });

  router.patch('/routines/:id', async (req, res) => {
    const changes = parse(req.body, ROUTINE_FIELDS);
    if (!(await owned(routines.getRoutineById, req))) return notFound(res);
    res.json(await routines.updateRoutine(req.params.id, changes));
  });

  router.delete('/routines/:id', async (req, res) => {
    if (!(await owned(routines.getRoutineById, req))) return notFound(res);
    await routines.deleteRoutine(req.params.id);
    res.sendStatus(204);
  });

  // Only one routine is active per user: activating one switches the others off (setActiveRoutine)
  router.post('/routines/:id/activate', async (req, res) => {
    if (!(await owned(routines.getRoutineById, req))) return notFound(res);
    res.json(await routines.setActiveRoutine(req.params.id));
  });

  router.post('/routines/:id/deactivate', async (req, res) => {
    if (!(await owned(routines.getRoutineById, req))) return notFound(res);
    res.json(await routines.deactivateRoutine(req.params.id));
  });

  router.use(['/presets', '/routines'], (err, _req, res, next) => {
    if (err instanceof routines.PresetNotOwnedError) return res.status(404).json({ error: err.message });
    if (err.code === '23505') return res.status(409).json({ error: 'You already have a routine with that name' });
    next(err);
  });

  return router;
}
