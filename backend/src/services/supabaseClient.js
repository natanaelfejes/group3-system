import { createServerClient, parseCookieHeader, serializeCookieHeader } from '@supabase/ssr';
import { config } from '../config/var.js';

const cookieOptions = { path: '/', sameSite: 'lax', secure: config.env.isProduction, httpOnly: true };

// A Supabase client for one request: reads the session from the request cookies, writes changes to the response.
export function createSupabaseClient(req, res) {
  return createServerClient(config.supaBase.url, config.supaBase.publishableKey, {
    cookieOptions,
    cookies: {
      getAll: () => parseCookieHeader(req.get('Cookie') ?? ''),
      setAll(cookiesToSet, cacheHeaders) {
        // Supabase can fire a sign-in event after the response went out. Writing a header then throws and kills the process.
        if (res.headersSent) {
          console.warn('Auth cookie update skipped: response already sent');
          return;
        }
        for (const { name, value, options } of cookiesToSet) {
          res.append('Set-Cookie', serializeCookieHeader(name, value, { ...options, ...cookieOptions }));
        }
        for (const [key, value] of Object.entries(cacheHeaders ?? {})) res.setHeader(key, value);
      },
    },
  });
}
