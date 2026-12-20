// ===== desks table =====
// mac_address links a row to the real desk: it is the id the simulator and the Pico use
// (e.g. cd:fb:1a:53:fb:e6). The database only accepts lowercase, so these functions lowercase it.
// user_id is unique: a user has at most one desk. Deleting a desk deletes its errors (cascade).
import { pool } from '../db.js';
import { rows, first, insertRow, updateRow, deleteRow } from './helpers.js';

const COLUMNS = ['manufacturer', 'mac_address', 'user_id', 'last_height'];

const lowerMac = (data) =>
  typeof data?.mac_address === 'string' ? { ...data, mac_address: data.mac_address.toLowerCase() } : data;

export const getAllDesks = (db = pool) => rows(db, 'select * from desks order by mac_address, desk_id');

export const getDeskById = (deskId, db = pool) => first(db, 'select * from desks where desk_id = $1', [deskId]);

export const getDeskByMac = (mac, db = pool) =>
  first(db, 'select * from desks where mac_address = $1', [String(mac).toLowerCase()]);

// The desk assigned to this user, or null.
export const getDeskByUser = (userId, db = pool) => first(db, 'select * from desks where user_id = $1', [userId]);

// { manufacturer, mac_address?, user_id?, last_height? } -> the new row.
export const createDesk = (desk, db = pool) => insertRow(db, 'desks', COLUMNS, lowerMac(desk));

// Any of the columns above. { user_id: null } frees the desk. Returns the changed row, or null.
export const updateDesk = (deskId, changes, db = pool) =>
  updateRow(db, 'desks', 'desk_id', deskId, COLUMNS, lowerMac(changes));

export const deleteDesk = (deskId, db = pool) => deleteRow(db, 'desks', 'desk_id', deskId);

// last_height is the height the user last moved the desk to, read by the return button on the Pico.
// Does nothing for a desk without a row.
export const setLastHeight = (mac, heightMm, db = pool) =>
  rows(db, 'update desks set last_height = $2 where mac_address = $1', [String(mac).toLowerCase(), heightMm]);

// [{ id, position_mm }] for every desk with a saved height. id is the MAC address.
export const getSavedPositions = (db = pool) =>
  rows(
    db,
    `select mac_address as id, last_height as position_mm from desks
     where mac_address is not null and last_height is not null order by mac_address`,
  );
// The MAC addresses that already have a row (lowercase).
export const getKnownMacs = async (db = pool) =>
  (await rows(db, 'select mac_address from desks where mac_address is not null')).map((row) => row.mac_address);

// A free desk row for a simulator desk. Nothing happens if the MAC already has a row, so a second sync
// or a maintenance power switch at the same moment can't make a duplicate. True if a row was added.
export async function addDeskIfMissing(mac, manufacturer, db = pool) {
  const added = await rows(
    db,
    'insert into desks (mac_address, manufacturer) values ($1, $2) on conflict (mac_address) do nothing returning desk_id',
    [String(mac).toLowerCase(), manufacturer],
  );
  return added.length > 0;
}
