// desks table
// mac_address links a row to the real desk: it is the id the simulator and the Pico use
// (e.g. cd:fb:1a:53:fb:e6), always lowercase.
// user_id is unique: a user has at most one desk. Deleting a desk deletes its errors (cascade).
import { pool } from '../db.js';
import { rows, first } from './helpers.js';

export const getAllDesks = (db = pool) => rows(db, 'select * from desks order by mac_address, desk_id');

// The desk assigned to this user, or null.
export const getDeskByUser = (userId, db = pool) => first(db, 'select * from desks where user_id = $1', [userId]);
