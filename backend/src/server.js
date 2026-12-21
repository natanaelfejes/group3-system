import express from 'express';
import { desksRouter, stuckWatch } from './routes/desks.js';
import { getDesk, getDeskConfig, getDeskState, listDeskIds, SimulatorError } from './services/deskSimulatorClient.js';
import { createSupabaseClient } from './services/supabaseClient.js';
import {config} from "./config/var.js";
import {authRouter, requireAuth} from "./routes/auth.js";
import { loadUser, requireRole, requireSelf, requireSelfInBody } from './middleware/roles.js';
import { UUID } from './repositories/helpers.js';
import { usersRouter } from './routes/users.js';
import { checkDb, pool } from './db.js';
import { healthRouter } from './routes/health.js';
import { userDataRouter } from './routes/userData.js';
import { presetsRoutinesRouter } from './routes/presetsRoutines.js';
import { insightsRouter } from './routes/insights.js';
import { maintenanceRouter } from './routes/maintenance.js';
import { heartbeatBody, presenceRouter } from './routes/presence.js';
import { createAtDesk } from './services/atDesk.js';
import { createMonitor, startLoop } from './services/healthMonitor.js';
import { configFromEnv } from './services/healthLogic.js';
import { addDeskIfMissing, getAllDesks, getKnownMacs } from './repositories/desks.js';
import { syncDesks } from './services/deskSync.js';
import { getLastHealth, recordPositionAt } from './repositories/health.js';
import { supabaseAdmin } from './services/supabaseAdmin.js';

const app = express();

app.set('trust proxy', 1); // behind nginx in compose, so req.ip is the real client (nginx sets X-Forwarded-For)
// Without SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY login is off: req.supabase stays unset and auth routes answer 503,
// while the desk, health and Pico routes keep working (tests and CI run without Supabase).
const authConfigured = Boolean(config.supaBase.url && config.supaBase.publishableKey);
app.use((req, res, next) => {
  if (!authConfigured) return next();
  try {
    req.supabase = createSupabaseClient(req, res);

    next();
  } catch(err) {
    res.status(500).json({error: "Failed internal initialisation"})
  }
})
// Health monitor and presence memory (docs/health-logic.md). Created here because the presence route has its own
// small body limit and so must be mounted before the app-wide JSON parser below. The loop is started at the end.
const healthConfig = configFromEnv();
const monitor = createMonitor(
  {
    listAssignedDesks: async () => (await getAllDesks()).filter((d) => d.user_id && d.mac_address),
    getHeight: async (mac) => (await getDeskState(mac)).position_mm,
    getLast: getLastHealth,
    record: recordPositionAt,
  },
  healthConfig,
);
const adminApi = process.env.ENABLE_USER_ADMIN_API === '1'; // admin-only routes: off unless exactly "1"
const atDesk = createAtDesk(Date.now, healthConfig.breakMin); // live presence in memory: the reminder break reset and the admin list

// Who may call what (SCRUM-75)
// A route without a rule here is open to everybody. Open on purpose: /api/health, /api/auth/* and the desk routes the Pico calls.
//   signedIn         any logged-in user, their row is in req.dbUser
//   only('admin')    only these roles
//   ownOr('admin')   the person in :userId, or these roles
const signedIn = [(req, res, next) => (req.user ? next() : requireAuth(req, res, next)), loadUser()];
const only = (...roles) => [...signedIn, requireRole(...roles)];
// Not a uuid: skip the rule, the route answers 400 or 404 itself
const skipUnlessUuid = (read) => (req, _res, next) => (UUID.test(String(read(req) ?? '')) ? next() : next('route'));
const ownOr = (...roles) => [skipUnlessUuid((req) => req.params.userId), ...signedIn, requireSelf('userId', ...roles)];

// Express routes /api/presence// to the same handler as /api/presence, but the exact-path rules below miss it
app.use((req, res, next) => (req.path.includes('//') ? res.status(404).json({ error: 'Not found' }) : next()));
app.all(['/api/health/:userId', '/api/heights/:userId'], ownOr());
app.all('/api/presence/heartbeat', heartbeatBody, skipUnlessUuid((req) => req.body?.userId), ...signedIn, requireSelfInBody('userId'));
if (adminApi) {
  app.all(['/api/users', '/api/users/:userId', '/api/db/desks'], only('admin'));
  app.all(['/api/presence', '/api/health/activity'], only('admin'));
  app.all('/api/stats/:userId', ownOr());
  app.all(['/api/users/:userId/export', '/api/users/:userId/data'], ownOr('admin'));
  app.all(['/api/maintenance/stuck', '/api/desks/:deskId/errors/fixed', '/api/desks/:deskId/power'], only('maintenance_worker', 'admin'));
}

// Off: the admin-only routes inside the shared routers answer 404.
if (!adminApi) {
  app.all(['/api/presence', '/api/health/activity', '/api/stats/:userId', '/api/desks/:deskId/errors/fixed', '/api/desks/:deskId/power'], (_req, res) =>
    res.status(404).json({ error: 'Not found' }),
  );
}

app.use('/api/presence', presenceRouter({ config: healthConfig, atDesk }));

app.use(express.json());

// Checks if the API, the simulator and the database are working.
// The database does not change the status code: the Pico only needs the simulator.
// db is "ok", "not configured" (no DATABASE_URL) or "error".
// Both checks run at the same time so a slow database can't push us past the 5 s Docker healthcheck.
app.get('/api/health', async (_req, res) => {
  const [db, simulatorError] = await Promise.all([
    checkDb().catch((err) => {
      console.error(`Database check failed: ${err.message || err.code}`); // connection refused has an empty message
      return 'error';
    }),
    listDeskIds().then(() => null, (err) => err),
  ]);
  if (simulatorError) {
    return res.status(503).json({ api: 'ok', simulator: 'error', db, error: simulatorError.message });
  }
  res.json({ api: 'ok', simulator: 'ok', db });
});

app.use('/api/desks', desksRouter);
app.use("/api/", authRouter);
app.use('/api', presetsRoutinesRouter());

app.use('/api/health', healthRouter(monitor, healthConfig, { atDesk }));
app.use('/api', insightsRouter(monitor));

// User admin (/api/users, /api/db/desks), the GDPR routes and maintenance: off unless ENABLE_USER_ADMIN_API=1.
if (adminApi) {
  app.use('/api', userDataRouter({ monitor, atDesk }));
  app.use('/api', usersRouter({ monitor, atDesk }));
  app.use('/api', maintenanceRouter({ stuck: stuckWatch, deskName: async (mac) => (await getDesk(mac)).config?.name ?? null }));
  if (!supabaseAdmin) console.warn('SUPABASE_SERVICE_ROLE_KEY is not set: deleting a user keeps their Google login account.');
}

// Any other URL gets a 404
app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((err, _req, res, _next) => {
  if (err instanceof RangeError || err.type === 'entity.parse.failed') {
    // 400 = bad desk id, bad position, or broken JSON
    res.status(400).json({ error: err.message });
  } else if (err instanceof SimulatorError && err.status === 404) {
    // 404 = desk doesn't exist or is turned off
    res.status(404).json({ error: 'Desk not found (it may be powered off)' });
  } else if (err instanceof SimulatorError) {
    // 503 = simulator is not running, 502 = simulator gave some other error
    // Only the message: err.cause can contain the full simulator URL, API key included.
    console.error(err.message);
    res.status(err.status === null ? 503 : 502).json({ error: err.message });
  } else {
    // 500 = a bug in our own code
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.listen(config.server.port, config.server.host, (error) => {
  if (error) {
    // EADDRINUSE: the port is taken (change PORT in .env). EADDRNOTAVAIL: HOST in .env is not an address of this computer.
    console.error(`Could not start the API on ${config.server.host}:${config.server.port}: ${error.message}`);
    process.exit(1);
  }
  console.log(`API listening on http://${config.server.host}:${config.server.port}`);
  if (pool) {
    // New simulator desks get a free row in desks, so admins can assign them (services/deskSync.js). At start, then every 5 min.
    const sync = () => syncDesks({ listMacs: listDeskIds, knownMacs: getKnownMacs, getConfig: getDeskConfig, addDesk: addDeskIfMissing });
    sync();
    setInterval(sync, Number(process.env.DESK_SYNC_MS) > 0 ? Number(process.env.DESK_SYNC_MS) : 300_000).unref();
  }
  // The health loop needs the database. HEALTH_LOOP=0 turns it off.
  if (pool && process.env.HEALTH_LOOP !== '0') {
    const pollMs = Number(process.env.HEALTH_POLL_MS) > 0 ? Number(process.env.HEALTH_POLL_MS) : 10_000;
    startLoop(monitor, pollMs);
  }
});
