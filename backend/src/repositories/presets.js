// presets table
// A user's saved desk heights. The database only accepts value 50 to 160 (check constraint).
// Deleting a preset sets the routines that used it to null for that phase (on delete set null).
import { pool } from '../db.js';
import { rows, first } from './helpers.js';

export const getPresetsByUser = (userId, db = pool) =>
  rows(db, 'select * from presets where user_id = $1 order by value, position_name', [userId]);

export const getPresetById = (presetId, db = pool) =>
  first(db, 'select * from presets where preset_id = $1', [presetId]);

// { user_id, position_name, value } -> the new row.
export const createPreset = ({ user_id, position_name, value }, db = pool) =>
  first(db, 'insert into presets (user_id, position_name, value) values ($1, $2, $3) returning *', [user_id, position_name, value]);

// { position_name?, value? } -> the changed row, or null. The owner can't be changed.
export const updatePreset = (presetId, { position_name, value }, db = pool) =>
  first(
    db,
    'update presets set position_name = coalesce($2, position_name), value = coalesce($3, value) where preset_id = $1 returning *',
    [presetId, position_name ?? null, value ?? null],
  );

// True if a preset was deleted.
export const deletePreset = async (presetId, db = pool) =>
  (await rows(db, 'delete from presets where preset_id = $1 returning preset_id', [presetId])).length > 0;
