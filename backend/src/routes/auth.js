import { urlNoPath, fullUrl} from "../helpers/urlHelper.js";
import {Router} from "express";
import {config} from "../config/var.js";
import { pool } from "../db.js";
import { pickUserRow } from "../helpers/pickUserRow.js";




export const authRouter = Router();

// Login is off when Supabase is not configured (see server.js)
authRouter.use("/auth", (req, res, next) => req.supabase ? next() : res.status(503).json({ error: "Login not configured" }));

authRouter.get("/auth/google", async (req, res) => {
    const currentUrl = config.client.url || urlNoPath(req); // the public address; the request's own Host is the fallback
    const supabase = req.supabase;

    const {data, error} = await supabase.auth.signInWithOAuth({
        provider: "google",
        options : {
            redirectTo: `${currentUrl}/api/auth/callback`
        }
    })

    if(error || !data?.url) {
        const currentFullUrl = fullUrl(req);
        console.error(`Error authenticating in ${currentFullUrl}: ${error}`);

        return res.status(500).json({error: "Failed to authenticate."})
    }

    return res.redirect(data.url);
})

authRouter.get("/auth/callback", async (req, res) => {
    const code = req.query.code;

    if(typeof code !== 'string') {
        return res.redirect(`${config.client.url ?? ''}/login?error=oauth`); // Routes should be adjusted later to fit the application structure
    }

    const { error } = await req.supabase.auth.exchangeCodeForSession(code);

    if (error) {
        return res.redirect(`${config.client.url ?? ''}/login?error=oauth`); // Routes should be adjusted later to fit the application structure
    }

    // Session cookies have been written automatically.
    return res.redirect(`${config.client.url ?? ''}/dashboard`); // Routes should be adjusted later to fit the application structure
})

export async function requireAuth(req, res, next) {
    if (!req.supabase) return res.status(503).json({ error: 'Login not configured' });
    try {
        const { data, error } = await req.supabase.auth.getClaims();

        if (error || !data?.claims) {
            return res.status(401).json({ error: 'Unauthorized' });
        }

        req.user = data.claims;
        next();

    } catch (error) {
        next(error);
    }
}

authRouter.post('/auth/logout', requireAuth, async (req, res) => {
    const { error } = await req.supabase.auth.signOut({
        scope: 'local'
    });

    if (error) {
        return res.status(500).json({ error: 'Logout failed' });
    }

    return res.json({ message: 'Logged out successfully' });
});

// The web app needs our own user row (user_id, role), not only the Supabase token: the role decides which pages show.
// Signed in with Google but no row in public.users yet = 403, an admin has to add the person first.
authRouter.get('/auth/me', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    try {
        // An admin-created row has its own id, so Google logins may also match by email (see pickUserRow). The row keeps its id (the other tables point at it).
        const { rows } = await pool.query(
            'select user_id, name, email, role from public.users where user_id = $1 or lower(email) = lower($2) order by created_at, user_id',
            [req.user.sub, req.user.email ?? ''],
        );
        const row = pickUserRow(rows, req.user);
        if (!row) return res.status(403).json({ error: 'No HeightHub account for this login' });
        return res.json(row);
    } catch (err) {
        console.error(`auth/me error: ${err.message || err.code}`);
        return res.status(503).json({ error: 'Database not reachable' });
    }
});
