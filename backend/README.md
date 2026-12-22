# Backend (Node.js API)

HTTP API for the web app and the Pico W. It talks to the [WiFi2BLE box simulator](https://source.coderefinery.org/sdm-edu/wifi2ble-box-simulator), which only listens on `localhost`, so nothing else can reach the desks directly.

## Running it

Easiest is `docker compose up --build` in the repo root, see [docs/deployment.md](../docs/deployment.md). The API is then on http://localhost:3000.

To work on the backend with auto-restart (Node.js 22.9 or newer):

1. Start only the simulator from the repo root: `docker compose up simulator`. It needs the root `.env` with `SIMULATOR_API_KEY`.
2. Create `backend/.env`:
   ```
   SIMULATOR_URL=http://localhost:8000
   SIMULATOR_API_KEY=<same key as in the root .env>
   DATABASE_URL=<Supabase connection string, optional>
   ```
3. In `backend/`: `npm install`, then `npm run dev`.
4. http://localhost:3000/api/health should show `{"api":"ok","simulator":"ok","db":"ok"}`. Without `DATABASE_URL`, `db` is `"not configured"`.

Get `DATABASE_URL` in Supabase under Project > Connect > Session pooler. The tables are created in Supabase, not by this code.

## Tests

`npm test`. The database tests need a local Postgres with a database whose name ends in `_test`, set in `TEST_DATABASE_URL`, and are skipped without it. They drop tables, so they refuse any other database. `test/schema.sql` is a copy of the Supabase tables, update it when a table changes.

## Desk endpoints

`:deskId` is the desk's MAC address, e.g. `cd:fb:1a:53:fb:e6`.

| Method | Path | Returns |
|---|---|---|
| GET | `/api/desks` | MAC addresses of the desks that are powered on |
| GET | `/api/desks/:deskId` | `{ id, config, state, usage, lastErrors }` |
| GET | `/api/desks/:deskId/state` | Position, speed, status and safety flags |
| GET | `/api/desks/:deskId/config` | `{ name, manufacturer }` |
| GET | `/api/desks/:deskId/usage` | `{ activationsCounter, sitStandCounter }` |
| GET | `/api/desks/:deskId/errors` | `[{ time_s, errorCode }]`, newest first |
| GET | `/api/desks/saved-positions` | The last height set from the website for each desk, used by the Pico's return button |
| PUT | `/api/desks/:deskId/position` | Body `{"position_mm": 1000}`, from 680 to 1320 |

`PUT` answers right away and the desk then moves about 32 mm per second. Read `/state` to follow it.

Errors are JSON, `{"error": "..."}`: 400 bad input, 404 desk not found or powered off, 502 the simulator rejected the request, 503 the simulator is not reachable.

The Pico uses the same endpoints, see [docs/pico-api.md](../docs/pico-api.md).

## Admin endpoints

These only exist when `ENABLE_USER_ADMIN_API=1`, otherwise they answer 404. They need an admin login (401 without a login, 403 for other roles).

| Method | Path | What it does |
|---|---|---|
| GET | `/api/users` | All users and their desk |
| GET | `/api/db/desks` | All desks and who has them |
| PATCH | `/api/users/:user_id` | Body `{role?, desk_id?}`, `desk_id: null` unassigns the desk |
| DELETE | `/api/users/:user_id` | Deletes the user, their routines, presets and health rows, and frees the desk |

The same flag turns on the presence list, stats, data export and maintenance routes. Who may call what is listed in `src/server.js`.

## Health and reminders

- Every 10 s the backend reads each assigned desk. Above 930 mm counts as standing, below 870 mm as sitting. A change is saved after the desk has stayed there for 2 minutes.
- A reminder is due after 45 minutes, or after the times in the user's active routine.
- The browser sends a heartbeat every 30 s while the site is open. After 2 minutes without one the person counts as away, after 10 minutes as on a break, which resets the reminder.
- Users can turn the heartbeat off, and export or delete their history in Settings.

The times and heights can be changed in `.env`, see `.env.example`.

Demo data: `node scripts/seed-demo.js --user <uuid>` shows what it would write, `--write` writes it.

## Code layout

| Folder | What is in it |
|---|---|
| `src/server.js` | Starts the app, login and role rules |
| `src/routes/` | The endpoints |
| `src/services/` | Logic: simulator client, health, reminders, presence, stats |
| `src/repositories/` | Database queries, one file per table |
