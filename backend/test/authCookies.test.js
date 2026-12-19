import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_PUBLISHABLE_KEY ||= 'anon-key';
const { createSupabaseClient } = await import('../src/services/supabaseClient.js');

// Prod crash 8 Dec: Supabase fired SIGNED_IN after the redirect was sent, setAll wrote a header, Node exited.
test('a sign-in event after the response was sent does not throw', async () => {
  const written = [];
  const res = {
    headersSent: false,
    append: (name, value) => { if (res.headersSent) throw Object.assign(new Error('headers sent'), { code: 'ERR_HTTP_HEADERS_SENT' }); written.push(value); },
    setHeader: () => { if (res.headersSent) throw new Error('headers sent'); },
  };
  const req = { headers: {}, get: () => '' };
  const client = createSupabaseClient(req, res);
  const session = { access_token: 'a', refresh_token: 'r', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer', user: { id: 'u1' } };

  await client.auth._saveSession(session);
  await client.auth._notifyAllSubscribers('SIGNED_IN', session); // before the response: the cookie is written
  assert.ok(written.some((c) => c.startsWith('sb-')), 'session cookie written before the response');

  res.headersSent = true;
  await client.auth._saveSession({ ...session, access_token: 'b' });
  await assert.doesNotReject(client.auth._notifyAllSubscribers('SIGNED_IN', { ...session, access_token: 'b' }));
});
