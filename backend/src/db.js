// Without DATABASE_URL the API still runs (the simulator endpoints don't need a database).
import pg from 'pg';

const { DATABASE_URL } = process.env;

// TLS for remote, unreadable or ?host= URLs. TODO: the certificate is not checked yet; add Supabase's CA.
export function isLocalUrl(url) {
  try {
    const u = new URL(url);
    return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname.toLowerCase()) && !u.searchParams.has('host');
  } catch {
    return false;
  }
}
const isLocal = isLocalUrl(DATABASE_URL ?? '');

export const pool = DATABASE_URL
  ? new pg.Pool({
      connectionString: DATABASE_URL,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 5,
      connectionTimeoutMillis: 2000,
      statement_timeout: 10000, // a stuck query or open transaction must not hold a connection for ever
      idle_in_transaction_session_timeout: 10000,
    })
  : null;

// An idle connection can die (DB restarts). Log only the message: errors can mention the host.
pool?.on('error', (err) => console.error(`Database connection error: ${err.message}`));

// The timeout covers a database that accepts the connection but never answers.
export async function checkDb() {
  if (!pool) return 'not configured';
  await pool.query({ text: 'select 1', query_timeout: 2000 });
  return 'ok';
}
