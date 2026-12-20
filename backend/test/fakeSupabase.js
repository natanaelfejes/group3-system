// Fake Supabase Auth for the tests (not a test file itself). getClaims() asks GET /auth/v1/user if a token is valid:
// this answers 200 for tokens made by loginCookie() and 401 for anything else.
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

  // { valid: false } gives a token the server must refuse
  function loginCookie(userId, { valid = true } = {}) {
    const now = Math.floor(Date.now() / 1000);
    // jti makes every token different, also two made in the same second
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
