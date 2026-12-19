// users table
// user_id is the id of a Supabase Auth account; the sign-up trigger creates the row. Deleting the auth
// account deletes the users row too (cascade).
import { pool } from '../db.js';
import { rows } from './helpers.js';

export const getAllUsers = (db = pool) => rows(db, 'select * from users order by name, user_id');
