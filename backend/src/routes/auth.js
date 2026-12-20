import { urlNoPath } from "../helpers/urlHelper.js";
import {Router} from "express";
import {config} from "../config/var.js";
import { pool } from "../db.js";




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
        console.error(`Google sign-in could not start: ${error}`);

        return res.status(500).json({error: "Failed to authenticate."})
    }

    return res.redirect(data.url);
})

authRouter.get("/auth/callback", async (req, res) => {
    const code = req.query.code;

    if(typeof code !== 'string') {
        return res.redirect(`${config.client.url ?? ''}/login?error=oauth`);
    }

    const { error } = await req.supabase.auth.exchangeCodeForSession(code);

    if (error) {
        return res.redirect(`${config.client.url ?? ''}/login?error=oauth`);
    }

    // Session cookies have been written automatically.
    return res.redirect(`${config.client.url ?? ''}/dashboard`);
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

// Our users row for the logged-in person (verified claims from requireAuth), or null.
// The Supabase trigger creates the row on the first Google sign-in with the same id as the login, so the id is enough.
export async function sessionUserRow(claims) {
    const { rows } = await pool.query('select user_id, name, email, role from users where user_id = $1', [claims.sub]);
    return rows[0] ?? null;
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
// Signed in but no row in public.users = 403 (the row is made by the sign-up trigger, or was deleted by an admin).
authRouter.get('/auth/me', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    try {
        const row = await sessionUserRow(req.user);
        if (!row) return res.status(403).json({ error: 'No HeightHub account for this login' });
        return res.json(row);
    } catch (err) {
        console.error(`auth/me error: ${err.message || err.code}`);
        return res.status(503).json({ error: 'Database not reachable' });
    }
});
