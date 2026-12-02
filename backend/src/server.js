import express from 'express';
import cors from "cors"
import { desksRouter, stuckWatch } from './routes/desks.js';
import { listDeskIds, SimulatorError } from './services/deskSimulatorClient.js';
import {AuthenticatorService} from "./services/authenticatorService.js";
import {config} from "./config/var.js";
import {authRouter, requireAuth} from "./routes/auth.js";
import { loadUser, requireRole, requireSelf, requireSelfInBody } from './middleware/roles.js';
import { UUID } from './repositories/helpers.js';
import { usersRouter } from './routes/users.js';
import { checkDb, pool } from './db.js';
import { healthRouter } from './routes/health.js';
import { userDataRouter } from './routes/userData.js';
import { insightsRouter } from './routes/insights.js';
import { maintenanceRouter } from './routes/maintenance.js';
import { snapshotUsage } from './services/usageSnapshot.js';
import { getDesk } from './services/deskSimulatorClient.js';
import { upsertUsage } from './repositories/usage.js';
import { presenceRouter } from './routes/presence.js';
import { createPresence } from './services/presence.js';
import { createAtDesk, FLUSH_MS } from './services/atDesk.js';
import { insertIntervals, PRESENCE_KEEP_DAYS, purgeOlderThan } from './repositories/presenceIntervals.js';
import { createMonitor, startLoop } from './services/healthMonitor.js';
import { configFromEnv } from './services/healthLogic.js';
import { getAllDesks } from './repositories/desks.js';
import { getLastHealth, recordPositionAt } from './repositories/health.js';
import { getDeskState } from './services/deskSimulatorClient.js';

const app = express();

// Set up cors policy and allow the web client to send cookies
// - Configures express to allow cross origin requests from the specified url, permitting cookies, authorization headers or certificates
app.use(cors({
  origin: config.client.url,
  credentials: true,
}));
app.set('trust proxy', 1); // behind nginx in compose, so req.ip is the real client (nginx sets X-Forwarded-For)
// Without SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY login is off: req.supabase stays unset and auth routes answer 503,
// while the desk, health and Pico routes keep working (tests and CI run without Supabase).
// It reads only cookies (no body), so it can run before the presence route below, which needs the login too.
const authConfigured = Boolean(config.supaBase.url && config.supaBase.publishableKey);
app.use((req, res, next) => {
  if (!authConfigured) return next();
  try {
    const authService = new AuthenticatorService(config.supaBase.publishableKey, config.supaBase.url);
    req.supabase = authService.getClient(req, res);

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
const adminApi = process.env.ENABLE_USER_ADMIN_API === '1'; // same switch as the users admin routes below
const presence = createPresence();
const atDesk = createAtDesk(); // the one at-desk signal: reminders, stats and the admin list all read it

// ===== Who may call what (SCRUM-75, NFR2) =====
// Every rule is here, before the routers, so this list is the whole picture. The checks are in middleware/roles.js.
// 401 = not logged in, 403 = logged in but not allowed (or no HeightHub account), 503 = login or database not set up.
// app.all(path) only matches that exact path, so a rule never spills over onto a longer URL.
// Open on purpose: /api/health (status check), /api/auth/*, and the desk routes the Pico calls without a login
// (GET /api/desks, GET .../state, PUT .../position). Locking those needs a device key for the Pico: a separate team decision.
const signedIn = [(req, res, next) => (req.user ? next() : requireAuth(req, res, next)), loadUser()]; // runs once per request
const only = (...roles) => [...signedIn, requireRole(...roles)];
// An id that is not a uuid can't belong to anybody, so the rule steps aside (next('route') skips the rest of this rule)
// and the route answers 400 itself, or 404 for /api/health/activity when the admin switch is off. A real id always needs the login.
const skipUnlessUuid = (read) => (req, _res, next) => (UUID.test(String(read(req) ?? '')) ? next() : next('route'));
const ownOr = (...roles) => [skipUnlessUuid((req) => req.params.userId), ...signedIn, requireSelf('userId', ...roles)];

// Per-person data: only the person themselves
app.all(['/api/health/:userId', '/api/heights/:userId'], ownOr()); // /api/health/activity is not a uuid: it gets the admin rule below
// The browser at the desk reports its own presence, never somebody else's. Parsed here (same 1 kB limit and the same
// answers for a bad body as routes/presence.js) so the check can read userId. The route then reuses the parsed body.
const heartbeatJson = express.json({ limit: '1kb' });
const parseHeartbeat = (req, res, next) =>
  heartbeatJson(req, res, (err) => {
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Body too large' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Body is not valid JSON' });
    next(err);
  });
app.all('/api/presence/heartbeat', parseHeartbeat, skipUnlessUuid((req) => req.body?.userId), ...signedIn, requireSelfInBody('userId'));
// The routes below only exist when ENABLE_USER_ADMIN_API=1, so their rules are only added then (otherwise they stay a plain 404)
if (adminApi) {
  app.all(['/api/users', '/api/users/:userId', '/api/db/desks'], only('admin'));
  app.all(['/api/presence', '/api/health/activity'], only('admin')); // named people and when their desk moved
  app.all('/api/stats/:userId', ownOr());
  app.all(['/api/users/:userId/export', '/api/users/:userId/data'], ownOr('admin')); // GDPR: the person, or an admin on their behalf
  app.all(['/api/maintenance/anomalies', '/api/desks/:deskId/errors/fixed', '/api/desks/:deskId/power'], only('maintenance_worker', 'admin'));
}

app.use('/api/presence', presenceRouter({ presence, monitor, config: healthConfig, atDesk, adminApi }));

app.use(express.json()); // lets us read JSON sent in requests
// ===== Routes =====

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

// All desk endpoints are in routes/desks.js
app.use('/api/desks', desksRouter);
app.use("/api/", authRouter);

// User admin (/api/users, /api/db/desks) and the GDPR routes: off unless ENABLE_USER_ADMIN_API=1.
// Who may use them is checked in "Who may call what" above.
if (adminApi) {
  app.use('/api', userDataRouter({ monitor, presence, atDesk })); // export and delete a user's own data (docs/health-logic.md)
  Object.assign(app.locals, { monitor, presence, atDesk }); // usersRouter DELETE clears them
  app.use('/api', usersRouter);
}

// Sit/stand status for the dashboard (see docs/health-logic.md). The monitor loop is started below.
app.use('/api/health', healthRouter(monitor, healthConfig, { adminApi, atDesk }));

// Stats and favourite heights (see docs/health-logic.md)
app.use('/api', insightsRouter(monitor, { adminApi, atDesk }));

// Desk anomaly flags for maintenance (see docs/health-logic.md)
app.use('/api', maintenanceRouter({ adminApi, stuck: stuckWatch, deskName: async (mac) => (await getDesk(mac)).config?.name }));

// Any other URL gets a 404
app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// ===== Error handling =====
// Every error thrown in the routes ends up here and becomes a JSON error.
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

// ===== Start the server =====
app.listen(config.server.port, config.server.host, (error) => {
  if (error) {
    // EADDRINUSE: the port is taken (change PORT in .env). EADDRNOTAVAIL: HOST in .env is not an address of this computer.
    console.error(`Could not start the API on ${config.server.host}:${config.server.port}: ${error.message}`);
    process.exit(1);
  }
  console.log(`API listening on http://${config.server.host}:${config.server.port}`);
  // Presence filter: one step per user every 30 s (PRESENCE_TICK_MS is for tests)
  const tickMs = Number(process.env.PRESENCE_TICK_MS) > 0 ? Number(process.env.PRESENCE_TICK_MS) : 30_000;
  let lastTick = Date.now();
  setInterval(() => {
    const since = lastTick;
    lastTick = Date.now();
    presence.tick((userId) => (monitor.snapshot(userId)?.lastMovedAt ?? 0) > since);
    atDesk.tick();
  }, tickMs).unref();
  if (pool) {
    // Every flush writes the queued intervals plus the open ones up to now (same start, later end), so a crash loses under 5 min.
    const flush = () => {
      const batch = atDesk.takeQueue();
      return insertIntervals([...batch, ...atDesk.checkpoints()]).catch((err) => {
        console.error(`Presence intervals write error: ${err.message || err.code}`);
        atDesk.putBack(batch);
      });
    };
    setInterval(flush, Number(process.env.PRESENCE_FLUSH_MS) > 0 ? Number(process.env.PRESENCE_FLUSH_MS) : FLUSH_MS).unref();
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => Promise.race([flush(), new Promise((r) => setTimeout(r, 3000))]).finally(() => process.exit(0))); // 3 s at most: an unreachable database must not block a stop
    // Retention: 90 days of intervals, checked at start and then daily
    const purge = () => purgeOlderThan(PRESENCE_KEEP_DAYS).catch((err) => console.error(`Presence retention error: ${err.message || err.code}`));
    purge();
    setInterval(purge, 86_400_000).unref();
  }
  // The health loop needs the database. HEALTH_LOOP=0 turns it off.
  if (pool && process.env.HEALTH_LOOP !== '0') {
    const pollMs = Number(process.env.HEALTH_POLL_MS) > 0 ? Number(process.env.HEALTH_POLL_MS) : 10_000;
    startLoop(monitor, pollMs);
    // Usage snapshot for the anomaly flags: at start, then hourly (each run overwrites today's row, so the last one wins and lands within an hour of midnight)
    const snapshot = () => snapshotUsage({ listDesks: getAllDesks, getDesk, save: upsertUsage });
    snapshot();
    setInterval(snapshot, 3_600_000).unref();
  }
});
