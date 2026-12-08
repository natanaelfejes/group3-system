// Picks the users row for a verified Supabase token (claims). No database, so it can be unit tested.
// rows must come oldest first (order by created_at, user_id): then "first email match" is deterministic.
// The email fallback is only for Google logins. app_metadata is set by Supabase and a user can't write it;
// user_metadata (email_verified) is user-writable, so it is never read.
export function pickUserRow(rows, claims) {
    const bySub = rows.find((row) => row.user_id === claims.sub);
    if (bySub) return bySub;
    if (claims.app_metadata?.provider !== 'google' || typeof claims.email !== 'string') return null;
    const email = claims.email.toLowerCase();
    return rows.find((row) => row.email.toLowerCase() === email) ?? null;
}
