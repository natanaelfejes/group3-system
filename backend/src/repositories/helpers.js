// Shared code for the table functions in this folder
// Every table function takes the database as its LAST argument, `db`. Leave it out to use the shared
// pool from db.js. Pass a pg.Pool (tests) or a client from pool.connect() (inside your own transaction).
// Database errors are not caught here: a broken constraint throws the pg error, with its .code
// (23505 duplicate, 23503 missing foreign key, 23514 check failed). Routes turn those into HTTP answers.
import pg from 'pg';

// A uuid in text form, any case.
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Runs one query and returns its rows.
export async function rows(db, text, params) {
  if (!db) throw new Error('Database not configured');
  return (await db.query(text, params)).rows;
}

// Runs one query and returns its first row, or null.
export async function first(db, text, params) {
  return (await rows(db, text, params))[0] ?? null;
}

// Runs fn(client) in one transaction when db is a pool. When db is already a client, the caller
// owns the transaction, so fn just runs on it.
export async function transaction(db, fn) {
  if (!db) throw new Error('Database not configured');
  if (!(db instanceof pg.Pool)) return fn(db);
  const client = await db.connect();
  let broken = null;
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch((rollbackErr) => (broken = rollbackErr));
    throw err;
  } finally {
    client.release(broken ?? undefined); // an error here makes the pool drop the connection
  }
}
