# Health logic: architecture note

The backend turns desk height into sit/stand periods, stores them in the `health` table and tells the dashboard when a reminder is due. It only knows the desk, never the person: "sitting" always means "the desk is at sitting height".

## Components

| Component | File | Job |
|---|---|---|
| Pure logic | `backend/src/services/healthLogic.js` | Threshold + buffer + settle time, reminder rule, minutes per day, stand height. No I/O, injectable clock, fully unit-tested. |
| Monitor loop | `backend/src/services/healthMonitor.js` | Every poll: list assigned desks, read each height, feed a per-user tracker, write confirmed changes. Dependencies are injected, so it is tested with fakes. |
| Repository | `backend/src/repositories/health.js` | `recordPositionAt`, `getLastHealth`, `getHealthWithPrevious` on the `health` table. |
| Routes | `backend/src/routes/health.js` | `GET /api/health/:userId` and `GET /api/health/activity`. |
| Presence | `routes/presence.js`, `services/presence.js`, `web/src/presence.ts` | Heartbeat route, in-memory store, browser hook. See "Presence signal". |
| Dashboard card | `web/src/pages/DashboardPage.tsx` | Polls the status every 5 s, shows desk height time, last movement, the reminder and the "Stand now" button. |
| Admin list | `web/src/pages/admin/AdminDesksPage.tsx` | One row per desk: "moved N min ago", "idle N min" or "no data". |

## Data flow

```
simulator --state--> monitor loop --observe(height)--> tracker (pure)
 (desks)              (every 10 s)                          | confirmed change
                                                            v
 dashboard <--GET /api/health/:userId-- route <-- health table (periods)
 admin page <--GET /api/health/activity-- route <-- monitor memory (last moved)
 "Stand now" --PUT /api/desks/:deskId/position--> simulator
```

The status route never calls the simulator, so it answers while the simulator is down. The loop logs a simulator or database failure once, then keeps trying.

## Sitting height or standing height

A height is at or above threshold + buffer: standing; at or below threshold - buffer: sitting; in between (the dead band) the previous class stays. A change only counts when the desk has stopped (moved at most 5 mm since the last poll) and stayed in the new class for the settle time. A bump, a flicker around the threshold or a slow drift inside the dead band never writes a row. The new period starts when the desk arrived, and the row is saved with that time.

| Setting | Default | Env variable | Why |
|---|---|---|---|
| Threshold | 900 mm | `HEALTH_THRESHOLD_MM` | Between typical sitting (about 720 mm) and standing (about 1100 mm) inside the real range 680-1320 mm. |
| Buffer | 30 mm | `HEALTH_BUFFER_MM` | Dead band 870-930 mm: wider than sensor noise, far from real sit and stand heights. |
| Settle time | 120 s | `HEALTH_SETTLE_S` | "A couple of minutes": ignores short bumps, logs real changes quickly. |
| Poll interval | 10 s | `HEALTH_POLL_MS` | The desk moves 32 mm/s, so a full travel (640 mm) takes 20 s: every movement is seen, and settling is 12 polls. |
| Movement tolerance | 5 mm | fixed | Above rounding noise, below any deliberate adjustment. |
| Default sit limit | 45 min | `HEALTH_DEFAULT_SIT_MIN` | Common advice for breaking up sitting. |

For manual tests shorten the loop, for example `HEALTH_SETTLE_S=5` and `HEALTH_POLL_MS=2000`, in `.env` (see `.env.example`; docker-compose passes both through). `HEALTH_LOOP=0` turns the loop off. The loop needs `DATABASE_URL`. Empty, zero or non-numeric values fall back to the defaults.

## Reminder

Due when the current period reaches its limit: the active routine's `sit_minutes` or `stand_minutes`, or 45 min of sitting height when there is no active routine (no default stand limit). It is computed from the period start, so it survives restarts and needs no extra table.

## Endpoints

`GET /api/health/:userId` (400 bad uuid, 503 without a database):

```json
{ "userId": "uuid", "position": "sitting", "since": "2026-11-30T08:00:00.000Z", "minutesInPosition": 52,
  "reminder": { "action": "stand", "limitMinutes": 45, "minutesInPosition": 52, "source": "default" },
  "today": { "sittingMinutes": 40, "standingMinutes": 20 },
  "deskId": "cd:fb:1a:53:fb:e6", "standHeightMm": 1100,
  "lastMovedAt": "2026-11-30T08:00:00.000Z", "lastMovedMinutesAgo": 52 }
```

- `today` counts minutes at sitting and standing height from the first row recorded today. With no row today it counts from when the backend first saw the desk, if that was today, otherwise 0. A desk left low overnight therefore does not show hours at 09:00. "Today" starts at midnight in the backend's time zone (set `TZ` to change).
- `reminder` is `null` when nothing is due. `lastMovedAt` is `null` until the desk has moved since the backend started.
- `deskId` and `standHeightMm` are for "Stand now": `PUT /api/desks/:deskId/position` with `{"position_mm": standHeightMm}`. The height is the active routine's standing preset (cm times 10, clamped to 680-1320 mm), else 1100 mm.

`GET /api/health/activity` returns one row per desk with a MAC address: `{deskId, manufacturer, lastMovedMinutesAgo}`, and nothing else (no height, no person, no reminder). The admin page shows "moved N min ago" up to 10 min, "idle N min" after that, "no data" when null.

## Presence signal

Answers one question for an admin: did this person use HeightHub, or did their desk move, in the last few minutes?

- **Measured:** the time of the last input (mouse move, key press, scroll, click, tab becoming visible) in the user's own HeightHub browser tab, and the time the desk last moved (from the monitor).
- **Not measured:** which keys, any text, pointer coordinates, screenshots, other tabs or apps, where the person is. No history, no per-day totals, no ranking (the admin list is sorted by name).
- **Status rule** (`presenceStatus` in `healthLogic.js`): `active` if app input or a desk move is under 5 min old. `idle` if both are 5 min or older. `unknown` if there is no heartbeat and no desk data, or the heartbeat is over 30 min old and there is no desk data. `minutesAgo` counts from the newer of the two and `source` (`app` or `desk`) names it. Env: `HEALTH_ACTIVE_WINDOW_MIN` (5), `HEALTH_PRESENCE_STALE_MIN` (30).
- **Flow:** the browser notes input with a 1 s throttle, and every 30 s, only if there was input since the last send, posts `{userId}` to `POST /api/presence/heartbeat` (204, 400 for a bad uuid or body, 413 over 1 kB). The backend keeps one timestamp per user in memory (at most 5000 users). `GET /api/presence` returns `[{userId, name, status, source, minutesAgo}]` for users who sent a heartbeat and exist in `users`.
- **Consent:** off by default. Settings has an "Activity sharing" switch stored in the browser (`localStorage`, `heighthub.shareActivity`). While off, no listener is attached and nothing is sent. While on, the health card says "Your admin can see whether you are active."
- **Limits:** a web page sees only its own tab, so "active" means "used the app", never "at the desk". The consent lives in the browser; a server-side consent flag has to come with the login work, and until then a script can post heartbeats for any user id. Memory only: a backend restart clears it. No auth yet (PR #13): `GET /api/presence` must go behind the admin role and the heartbeat behind the logged-in user.
- **GDPR:** opt-in, data minimisation (one timestamp per user, in memory, no content captured), and the user can switch it off at any time.

## Limits

- Desk height and movement are the only desk signals, plus the opt-in app input above. Nobody can tell whether a person is at the desk, so the UI shows desk height time and "last moved" only.
- Last-moved is in memory: it resets when the backend restarts and is `null` until the next movement.
- After a restart the loop continues from the last `health` row; downtime counts as one continuous period.
- Only desks with both a `mac_address` and a `user_id` are tracked. One poll per desk per interval, not load-tested.
- No authentication yet: both endpoints are open like `/api/desks`. `/api/health/activity` must go behind the admin role, and `/api/health/:userId` behind the logged-in user, once PR #13 lands. The dashboard reads the user id from the saved login; the demo login id is not a uuid, so the card shows a quiet "no health data" line until real login exists.

## Not built

Reminder escalation levels, a daily stand goal percentage, a daily streak, snooze/repeat (needs stored state and a POST), detecting whether a person is at the desk (the presence signal above is app input and desk movement only), a demo-timings badge.
