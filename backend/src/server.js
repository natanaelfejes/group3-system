import express from 'express';
import cors from "cors"
import { desksRouter } from './routes/desks.js';
import { listDeskIds, SimulatorError } from './services/deskSimulatorClient.js';
import {AuthenticatorService} from "./services/authenticatorService.js";
import {config} from "./config/var.js";
import {authRouter} from "./routes/auth.js";
import { usersRouter } from './routes/users.js';
import { checkDb } from './db.js';

///!! Important
///   The requireAuth() method has to be added to all routes that require auth.
///!!

const app = express();

// Set up cors policy and allow the web client to send cookies
// - Configures express to allow cross origin requests from the specified url, permitting cookies, authorization headers or certificates
app.use(cors({
  origin: config.client.url,
  credentials: true,
}));
app.set('trust proxy', 1); // behind nginx in compose, so req.ip is the real client (nginx sets X-Forwarded-For)
app.use(express.json()); // lets us read JSON sent in requests
// Without SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY login is off: req.supabase stays unset and auth routes answer 503,
// while the desk, health and Pico routes keep working (tests and CI run without Supabase).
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

// User admin (/api/users, /api/db/desks): no authentication yet, so it is off unless ENABLE_USER_ADMIN_API=1.
// Enable it only when requests are authenticated (nginx exposes /api/ publicly).
if (process.env.ENABLE_USER_ADMIN_API === '1') app.use('/api', usersRouter);

// Any other URL gets a 404
app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// ===== Error handling =====
// IMPORTANT: every error thrown in the routes ends up here.
// We turn it into a JSON error with the right status code.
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
    // IMPORTANT: "fail fast" = if the server can't start, stop right away instead of
    // running half-broken. We print a clear reason first, so it's easy to fix. Common ones:
    //   EADDRINUSE    = something else already uses this port (change PORT in .env)
    //   EADDRNOTAVAIL = HOST in .env is not an address of this computer
    // process.exit(1) stops the program; 1 means "ended with an error" (0 would mean success).
    console.error(`Could not start the API on ${config.server.host}:${config.server.port}: ${error.message}`);
    process.exit(1);
  }
  console.log(`API listening on http://${config.server.host}:${config.server.port}`);
});
