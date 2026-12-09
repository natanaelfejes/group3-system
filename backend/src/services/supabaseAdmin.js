import { createClient } from '@supabase/supabase-js';
import { config } from '../config/var.js';

// Supabase client with the service role key. It can manage login accounts (auth.users), so it only ever runs here
// in the backend. Without SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY it is null and login accounts are left alone.
export const supabaseAdmin = config.supaBase.url && config.supaBase.serviceRoleKey
  ? createClient(config.supaBase.url, config.supaBase.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;

// Deletes the person's Google login account in Supabase, so nothing of them is left and they can sign up again later.
// Answers 'deleted', 'already gone' (Supabase didn't know the id) or 'skipped' (no admin client). Other errors are thrown.
export async function deleteLoginAccount(userId, admin = supabaseAdmin) {
  if (!admin) return 'skipped';
  const { error } = await admin.auth.admin.deleteUser(userId);
  if (!error) return 'deleted';
  if (error.status === 404) return 'already gone';
  throw error;
}
