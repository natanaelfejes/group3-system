// ===== Role checks for backend routes (SCRUM-75, NFR2) =====
// Each role may only reach its own endpoints and data, and the SERVER checks it (hiding a page in the web app is not enough).
// Which route needs what is listed in one place: "Who may call what" in server.js. Use them AFTER requireAuth
// (routes/auth.js), which checks the login and puts the token's claims in req.user:
//
//   app.all('/api/something', requireAuth, loadUser(), requireRole('admin'));
//
// - loadUser()                 looks the logged-in person up in OUR users table and puts that row in req.dbUser.
// - requireRole('admin', ...)  only lets the request through if req.dbUser.role is one of the given roles.
// - requireSelf('userId', ...) only lets it through if :userId in the URL is the person's own id (or they have one of the roles).
//
// Why the role comes from the database and not from the token:
// - Supabase tokens have a "role" claim, but it is always "authenticated" (Supabase's own role, not ours).
// - user_metadata in the token can be changed by the user themselves, so trusting it would let anyone
//   make themselves admin. Only the users table (which only an admin can change) is trusted.
// That is also why we use req.dbUser and never write our role into req.user.
import { pool } from '../db.js';
import { UUID } from '../repositories/helpers.js';
import { findUserForLogin } from '../repositories/users.js';

export const ROLES = ['admin', 'worker', 'maintenance_worker'];

// findUser and db can be swapped in tests, so they don't need a real database. Normal code just calls loadUser().
export function loadUser({ findUser = findUserForLogin, db = pool } = {}) {
  return async (req, res, next) => {
    if (req.dbUser) return next(); // already loaded by an earlier rule for the same request
    if (!req.user?.sub) return res.status(401).json({ error: 'Unauthorized' });
    if (!db) return res.status(503).json({ error: 'Database not configured' });
    try {
      const user = await findUser(req.user, db);
      if (!user) {
        // Logged in with Google, but an admin hasn't added them to HeightHub (no row in users).
        // 403, not 401: logging in again won't help. Same answer as /api/auth/me.
        return res.status(403).json({ error: 'No HeightHub account for this login' });
      }
      req.dbUser = user;
      next();
    } catch (err) {
      // Only the message: pg errors can mention the database host
      console.error(`Login lookup error: ${err.message || err.code}`);
      res.status(503).json({ error: 'Database not reachable' });
    }
  };
}

// Checked once when the rule is set up, so a typo like requireRole('admn') crashes at start-up
// instead of quietly locking everyone out (or letting everyone in).
function checkRoles(roles) {
  const unknown = roles.filter((role) => !ROLES.includes(role));
  if (unknown.length) throw new TypeError(`unknown role(s): ${unknown.join(', ')}`);
}

// A bug in the rule setup (loadUser is missing before it). Fail closed: never let it through.
const missingLoadUser = (name) => new Error(`${name} was used without loadUser before it`);

export function requireRole(...roles) {
  if (!roles.length) throw new TypeError('requireRole needs at least one role');
  checkRoles(roles);
  return (req, res, next) => {
    if (!req.dbUser) return next(missingLoadUser('requireRole'));
    if (!roles.includes(req.dbUser.role)) return res.status(403).json({ error: 'Forbidden' });
    next();
  };
}

// For per-person data like /api/stats/:userId: a worker may read their own, never somebody else's.
// alsoAllowed: roles that may read anybody's (e.g. 'admin' for the GDPR export). Ids are compared without letter case.
// A param that is not a uuid is let through: the route itself answers 400 for it, without any data.
export function requireSelf(param, ...alsoAllowed) {
  checkRoles(alsoAllowed);
  return (req, res, next) => {
    if (!req.dbUser) return next(missingLoadUser('requireSelf'));
    const id = String(req.params[param] ?? '');
    if (!UUID.test(id)) return next();
    if (id.toLowerCase() === req.dbUser.user_id.toLowerCase() || alsoAllowed.includes(req.dbUser.role)) return next();
    res.status(403).json({ error: 'Forbidden' });
  };
}

// Same idea for a JSON body field (the presence heartbeat sends { userId }). The body must be parsed already.
export function requireSelfInBody(field) {
  return (req, res, next) => {
    if (!req.dbUser) return next(missingLoadUser('requireSelfInBody'));
    const id = req.body?.[field];
    if (typeof id !== 'string' || !UUID.test(id)) return next(); // the route answers 400
    if (id.toLowerCase() === req.dbUser.user_id.toLowerCase()) return next();
    res.status(403).json({ error: 'Forbidden' });
  };
}
