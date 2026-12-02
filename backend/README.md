# Backend (Node.js API)

Wraps the [WiFi2BLE box simulator](https://source.coderefinery.org/sdm-edu/wifi2ble-box-simulator) and exposes a small HTTP API for the Pico W and the web app.

The simulator only listens on `localhost`, so the Pico W cannot reach it directly. It goes through this API instead.

```
Pico W / web app  --HTTP-->  this API (:3000)  --HTTP-->  simulator (:8000, localhost only)
```

## Running it

Easiest: `docker compose up --build` in the repo root runs the simulator, this API and the web app (see [docs/deployment.md](../docs/deployment.md)). The API is then on http://localhost:3000.

To work on the backend with auto-restart instead:

1. Start only the simulator (repo root, needs the root `.env` with `SIMULATOR_API_KEY`): `docker compose up simulator`. Leave the `api` container off, it uses port 3000 too.
2. Create `backend/.env` (not in git):
   ```
   SIMULATOR_URL=http://localhost:8000
   SIMULATOR_API_KEY=<same key as SIMULATOR_API_KEY in the root .env>
   DATABASE_URL=<Supabase connection string, optional, see below>
   ```
3. In `backend/`: `npm install`, then `npm run dev`.
4. Check http://localhost:3000/api/health. It should show `{"api":"ok","simulator":"ok","db":"ok"}`. `db` is `"not configured"` without `DATABASE_URL` and `"error"` if the database cannot be reached (the status code only depends on the simulator).

Requires Node.js 22.9 or newer.

## Database (Supabase)

`src/db.js` exports a `pg` connection pool built from `DATABASE_URL`. Get the string in the Supabase dashboard: Project > Connect > Session pooler (works over IPv4, the VM needs that). Keep it in `.env` only. Connections to a remote database use TLS, but the certificate is not checked yet (see the TODO in `src/db.js`). Tables (`users`, `desks`, `presets`, ...) are created in Supabase, not by this code.

## Who may call what (login and roles, SCRUM-75)

The server checks the login and the role on every route below; hiding a page in the web app is not enough (NFR2). The login is the Supabase session cookie set by `/api/auth/google`. The role always comes from the `users` table, never from the token (the token's own `role` claim is always `authenticated`, and users can edit their own metadata), so a changed role counts from the next request. All rules are in one list, "Who may call what" in `src/server.js`; the checks are in `src/middleware/roles.js`.

| Route | Who |
|---|---|
| `GET /api/health`, `/api/auth/*` | anyone |
| `GET /api/desks`, `GET /api/desks/:deskId[/state\|/config\|/usage\|/errors]`, `PUT /api/desks/:deskId/position` | anyone: the Pico calls them without a login (locking them needs a device key, a team decision) |
| `GET /api/health/:userId`, `GET /api/heights/:userId`, `GET /api/stats/:userId`* | only that user |
| `POST`/`DELETE /api/presence/heartbeat` | logged in, and the body's `userId` must be your own |
| `GET`/`HEAD /api/users/:userId/export`, `DELETE /api/users/:userId/data`* | that user, or an admin |
| `GET /api/presence`*, `GET /api/health/activity`* | admin |
| `/api/users`, `/api/users/:user_id`, `/api/db/desks`* | admin |
| `GET /api/maintenance/anomalies`*, `POST /api/desks/:deskId/errors/fixed`*, `PUT /api/desks/:deskId/power`* | maintenance worker or admin |

\* Only there when `ENABLE_USER_ADMIN_API=1` (404 otherwise).

| Answer | When |
|---|---|
| 401 `Unauthorized` | not logged in, or the token is invalid or expired |
| 403 `No HeightHub account for this login` | logged in with Google, but no row in `users` (same answer as `/api/auth/me`) |
| 403 `Forbidden` | logged in, but the role or the user id is not allowed |
| 503 `Login not configured` | no `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY` |
| 503 `Database not configured` / `Database not reachable` | the role can't be looked up |

The login is checked before the route reads anything. Only an id that is not a uuid (which can't belong to anybody) still gets the route's own 400 without a login. Logins are matched to a `users` row like `/api/auth/me` does (`findUserForLogin` in `src/repositories/users.js`: by id, or by email for Google logins, see `src/helpers/pickUserRow.js`).

To protect a new route, add a line to "Who may call what" in `src/server.js`, for example `app.all('/api/something', only('admin'))`, `ownOr()` for per-person data, or `signedIn` for any logged-in user. Take the user id from `req.dbUser.user_id`, never from the URL or body alone.

> **Warning:** the VM serves plain HTTP on port 80, so the login cookie can be read on the network. Keep `ENABLE_USER_ADMIN_API` off on the VM until the site uses HTTPS. It is not set in docker-compose or CI on purpose.

Tests log in through `test/fakeSupabase.js`, a tiny stand-in for Supabase Auth, so no real Supabase project is needed. `test/roles.test.js` needs no database; the route tests that log in need `TEST_DATABASE_URL` (see below).

## User admin API (off by default)

`GET/POST /api/users`, `PATCH/DELETE /api/users/:user_id` and `GET /api/db/desks` read and change the `users` and `desks` tables. They are only mounted when `ENABLE_USER_ADMIN_API=1` is set; otherwise they answer the normal JSON 404. Only admins may use them (see above). With the flag on and no database they answer 503 `Database not configured`. An admin can't delete their own account or remove their own admin role (409), so the last admin can't lock everybody out.

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/users` | | `[{user_id, name, email, role, created_at, desk_id}]` ordered by name. `desk_id` is the user's desk or `null` |
| GET | `/api/db/desks` | | `[{desk_id, manufacturer, user_id}]` (`user_id` is `null` when free) |
| POST | `/api/users` | `{name, email, role, desk_id?}` | 201 and the user. `desk_id` missing or `null` means no desk. `name` 1 to 100 characters (trimmed), `email` valid and at most 254, `role` is `admin`, `worker` or `maintenance_worker` |
| PATCH | `/api/users/:user_id` | `{role?, desk_id?}` | 200 and the user. `desk_id: null` unassigns, a uuid moves the user to that (free) desk. Other keys are a 400 |
| DELETE | `/api/users/:user_id` | | 204. Frees the desk and deletes the user's `routines`, `presets` and `health` rows |

Each write is one transaction. Errors are JSON `{"error": "..."}`: 400 bad body or uuid (also no `Content-Type: application/json`), 404 user not found, 409 email already used (any letter case) or desk already taken, 422 desk from the body not found (not 404, the web app reads every 404 as "API not available"), 503 `Database not configured` or database not reachable.

Tests for it need a throwaway Postgres on localhost and skip without `TEST_DATABASE_URL`, see the top of `test/users.test.js`. They drop and re-create tables, so they refuse any URL whose host is not localhost, 127.0.0.1 or ::1 (as pg reads it, including `?host=`) or whose database name does not end in `_test`. Create that database first, for example `POSTGRES_DB=group3_test` on the throwaway container.

## Endpoints

`:deskId` is the desk's MAC address, e.g. `cd:fb:1a:53:fb:e6`. Get the list from `GET /api/desks`.

| Method | Path | Returns |
|---|---|---|
| GET | `/api/health` | `{"api":"ok","simulator":"ok","db":"ok"}`, or 503 if the simulator can't be used (`db` never changes the status) |
| GET | `/api/desks` | `["cd:fb:1a:53:fb:e6", "ee:62:5b:b8:73:1d"]`: desks that are powered on |
| GET | `/api/desks/:deskId` | Everything: `{ id, config, state, usage, lastErrors }` |
| GET | `/api/desks/:deskId/state` | `{ position_mm, speed_mms, status, isPositionLost, isOverloadProtectionUp, isOverloadProtectionDown, isAntiCollision }` |
| GET | `/api/desks/:deskId/config` | `{ name, manufacturer }` |
| GET | `/api/desks/:deskId/usage` | `{ activationsCounter, sitStandCounter }` |
| GET | `/api/desks/:deskId/errors` | `[{ time_s, errorCode }]`, newest first (93 = collision) |
| PUT | `/api/desks/:deskId/position` | Body `{"position_mm": 1000}`. Returns `{"position_mm": 1000}`, the target the desk accepted |

Errors are always JSON: `{"error": "..."}`.

| Status | Meaning |
|---|---|
| 400 | Bad desk id, or bad body (`position_mm` must be a whole number from 680 to 1320, `Content-Type: application/json`) |
| 404 | Desk not found, or it is powered off (the simulator powers desks off at random) |
| 502 | The simulator rejected the request, e.g. wrong `SIMULATOR_API_KEY` (the message says which) |
| 503 | The simulator is not running or not reachable |

### Moving a desk

`PUT .../position` returns immediately. The desk then moves about 32 mm per second, so poll `GET .../state` to follow it: `speed_mms` is positive going up, negative going down, and 0 when it has stopped. Positions must be 680–1320 mm (the simulator's limits). Anything outside that range gets a 400.

## Calling it from the Pico W

The Pico calls the deployed backend through port 80: `http://4.233.89.145/api/...`. Exact requests, errors and firmware notes are in [docs/pico-api.md](../docs/pico-api.md). Never call the simulator directly, its key would end up in the firmware.

## Code layout

| File | What it does |
|---|---|
| `src/services/deskSimulatorClient.js` | One function per simulator call: `listDeskIds`, `getDesk`, `getDeskState`, `getDeskConfig`, `getDeskUsage`, `getDeskErrors`, `setDeskPosition`. Import these from any backend code that needs desks. |
| `src/routes/desks.js` | The `/api/desks` endpoints |
| `src/routes/users.js` | The user admin endpoints (only when `ENABLE_USER_ADMIN_API=1`, admins only) |
| `src/middleware/roles.js` | `loadUser()`, `requireRole(...)`, `requireSelf(...)`: the login and role checks used by "Who may call what" in `src/server.js` |
| `src/repositories/*.js` | One file per database table (`users`, `desks`, `presets`, `routines`, `health`, `errors`) with plain functions to read and write it, e.g. `getPresetsByUser(userId)`, `createRoutine({...})`, `setActiveRoutine(routineId)`. Each takes the database as an optional last argument (default: the pool from `db.js`). They throw the pg error when a database rule is broken (e.g. `23505` duplicate). Only the health code uses them so far. Tested in `test/repositories.test.js` against `test/schema.sql`, a copy of the real Supabase tables: keep it in sync when a table changes. |
| `src/services/healthLogic.js` | Pure sit/stand and reminder rules (no I/O, injectable clock). Rules and numbers: [docs/health-logic.md](../docs/health-logic.md) |
| `src/services/healthMonitor.js` | The loop: polls each assigned desk, writes sit/stand periods to `health`. Needs `DATABASE_URL`; `HEALTH_LOOP=0` turns it off |
| `src/routes/health.js` | `GET /api/health/:userId` (current reminder, today's minutes, last movement, desk id for "Stand now") and `GET /api/health/activity` (when each desk last moved; only when `ENABLE_USER_ADMIN_API=1`). Settings (`HEALTH_POLL_MS`, `HEALTH_THRESHOLD_MM`, ...) are in the doc |
| `src/routes/presence.js` | `POST` and `DELETE /api/presence/heartbeat`, and `GET /api/presence` (only when `ENABLE_USER_ADMIN_API=1`; active or idle per user who opted in; in memory, see the doc) |
| `src/server.js` | Entry point: Express app, `/api/health`, turns errors into HTTP status codes |

Simulator quirks the client already handles:
- Desk IDs are put into the simulator URL raw, because the simulator doesn't URL-decode paths.
- `getDeskErrors` reads the full desk, because the simulator's `/lastErrors` answers 404 when there are no errors.
- The API key never appears in error messages or logs.
