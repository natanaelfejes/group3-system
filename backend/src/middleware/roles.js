// ===== Role checks (SCRUM-75) =====
// Used in the "Who may call what" list in server.js, after requireAuth.
// The role comes from our users table: the role in the Supabase token is always "authenticated".
import { pool } from '../db.js';
import { UUID } from '../repositories/helpers.js';
import { sessionUserRow } from '../routes/auth.js';

export const ROLES = ['admin', 'worker', 'maintenance_worker'];

// Puts the logged-in person's users row in req.dbUser. Tests pass their own findUser and db.
export function loadUser({ findUser = sessionUserRow, db = pool } = {}) {
  return async (req, res, next) => {
    if (req.dbUser) return next();
    if (!req.user?.sub) return res.status(401).json({ error: 'Unauthorized' });
    if (!db) return res.status(503).json({ error: 'Database not configured' });
    try {
      const user = await findUser(req.user);
      if (!user) return res.status(403).json({ error: 'No HeightHub account for this login' });
      req.dbUser = user;
      next();
    } catch (err) {
      console.error(`Login lookup error: ${err.message || err.code}`);
      res.status(503).json({ error: 'Database not reachable' });
    }
  };
}

// Runs at start-up, so a typo in a role name crashes there.
function checkRoles(roles) {
  const unknown = roles.filter((role) => !ROLES.includes(role));
  if (unknown.length) throw new TypeError(`unknown role(s): ${unknown.join(', ')}`);
}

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

// Only the person themselves, or one of the alsoAllowed roles. The route answers 400 for an id that is not a uuid.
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

// Same check for an id in the JSON body
export function requireSelfInBody(field) {
  return (req, res, next) => {
    if (!req.dbUser) return next(missingLoadUser('requireSelfInBody'));
    const id = req.body?.[field];
    if (typeof id !== 'string' || !UUID.test(id)) return next();
    if (id.toLowerCase() === req.dbUser.user_id.toLowerCase()) return next();
    res.status(403).json({ error: 'Forbidden' });
  };
}
