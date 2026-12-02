// A tiny stand-in for Supabase Auth, for tests that run the real server. Not a test file itself.
// Point the server at it with SUPABASE_URL=fake.url and SUPABASE_PUBLISHABLE_KEY=anything.
//
// How the real login check works (requireAuth -> supabase.auth.getClaims()):
// 1. The session is read from the cookie sb-<first part of the Supabase host>-auth-token.
// 2. For tokens signed with a shared secret (alg HS256) the library asks Supabase
//    GET /auth/v1/user with the token, and only trusts it if Supabase says 200.
// So this fake answers /auth/v1/user: 200 for tokens made by loginCookie(), 401 for anything else.
// The tokens are not really signed. That's fine: the server can only trust them by asking the fake.
import http from 'node:http';
import { randomUUID } from 'node:crypto';

const b64url = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

export async function startFakeSupabase() {
  const known = new Map(); // access token -> user id

  const server = http.createServer((req, res) => {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (req.url.startsWith('/auth/v1/user') && known.has(token)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ id: known.get(token), aud: 'authenticated', role: 'authenticated' }));
    }
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 401, error_code: 'bad_jwt', msg: 'invalid JWT' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  // supabase-js names the cookie after the first part of the host: 127.0.0.1 -> sb-127-auth-token
  const cookieName = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`;

  // Builds the access token and session cookie of a logged-in user.
  // { valid: false } gives a token the fake rejects, like a forged or revoked one.
  function loginCookie(userId, { valid = true } = {}) {
    const now = Math.floor(Date.now() / 1000);
    // jti (a random id) makes every token different. Without it, a valid and a forged token made in the
    // same second for the same user would be the same text, and the forged one would pass.
    const claims = { sub: userId, role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 3600, jti: randomUUID() };
    const token = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(claims)}.${b64url('not-really-signed')}`;
    if (valid) known.set(token, userId);
    const session = {
      access_token: token,
      refresh_token: 'test-refresh-token',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: now + 3600,
      user: { id: userId, aud: 'authenticated', role: 'authenticated' },
    };
    return `${cookieName}=base64-${b64url(session)}`;
  }

  return {
    url,
    loginCookie,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
