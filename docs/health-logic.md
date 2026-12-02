# Health logic: architecture note

The backend turns desk height into sit/stand periods, stores them in the `health` table and tells the dashboard when a reminder is due. It reads the desk, not the person: "sitting" means "the desk is at sitting height". But a desk MAC identifies one person (`desks.user_id` is unique), so everything below that is tied to a desk or a user id is personal data, and is handled that way.

## Components

| Component | File | Job |
|---|---|---|
| Pure logic | `backend/src/services/healthLogic.js` | Threshold + buffer + settle time, reminder rule, minutes per day, stand height. No I/O, injectable clock, fully unit-tested. |
| Monitor loop | `backend/src/services/healthMonitor.js` | Every poll: list assigned desks, read each height, feed a per-user tracker, write confirmed changes. Dependencies are injected, so it is tested with fakes. |
| Repository | `backend/src/repositories/health.js` | `recordPositionAt`, `getLastHealth`, `getHealthWithPrevious` on the `health` table. |
| Routes | `backend/src/routes/health.js` | `GET /api/health/:userId` and `GET /api/health/activity` (admin switch, see Endpoints). |
| Insights | `services/insights.js`, `routes/insights.js` | Pure stats, goal recommendation, favourite heights, presence filter. See "Insights". |
| Presence | `routes/presence.js`, `services/presence.js`, `web/src/presence.ts` | Heartbeat route, in-memory store, browser hook. See "Presence signal". |
| Dashboard card | `web/src/pages/DashboardPage.tsx` | Polls the status every 5 s, shows desk height time, last movement, the reminder and the "Stand now" button. |
| Admin lists | `web/src/pages/admin/AdminDesksPage.tsx` | Desk activity ("moved N min ago", "idle N min", "no data") and user activity. Shows "Admin data is switched off." on 404 or 503. |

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
| Default stand limit | 45 min | `HEALTH_DEFAULT_STAND_MIN` | Without a routine, standing this long gives a "sit down" reminder. |
| Break gap | 10 min | `HEALTH_BREAK_MIN` | No dashboard poll for this long counts as a break (see Reminder). |

For manual tests shorten the loop, for example `HEALTH_SETTLE_S=5` and `HEALTH_POLL_MS=2000`, in `.env` (see `.env.example`; docker-compose passes both through). `HEALTH_LOOP=0` turns the loop off. The loop needs `DATABASE_URL`. Empty, zero or non-numeric values fall back to the defaults.

## Reminder

Due when the current period reaches its limit: the active routine's `sit_minutes` or `stand_minutes`, or, with no active routine, the sit limit below (45 min default) while sitting and `HEALTH_DEFAULT_STAND_MIN` (45 min) while standing.

**Time at the desk.** "At desk" is the main metric: sit/stand time, goals, the reminder clock, favourite heights and the adaptive reward all count only while the person is at the desk. One helper decides (`services/atDesk.js`, `deskStatus`), fed by the presence heartbeat (below):

- **Present:** `active`, or `idle` under 5 min, and not `locked`, and a heartbeat in the last 2 min.
- **Away:** `locked`, `idle` 5 min or more, or no heartbeat for 2 min or more (laptop closed, tab closed).
- **A break** is away for `HEALTH_BREAK_MIN` (10) min or more. A short absence pauses the reminder clock; a break resets it, so the reminder is `null` right after one. `atDeskMinutes` in the health response is that clock; `minutesInPosition` stays the desk-height time.
- **Intervals.** The backend turns heartbeats into closed intervals (`presence_intervals`, `backend/sql/005-presence-intervals.sql`: user, start, end). Gaps under 2 min are merged, so a flickering signal is one interval. Closed intervals are queued in memory and written in one batch every 5 min (`PRESENCE_FLUSH_MS`), never per heartbeat. Each flush also writes the open interval up to now (an upsert on user and start, so the same row grows and then closes), and SIGTERM or SIGINT flushes once more, so a crash loses at most 5 min of the open interval. Reads merge the table with what is still in memory.
- **Stats.** `dailySummary`, today and week minutes, the goal recommendation, the sit-bout limit and the favourite heights (a height counts only if the person was at the desk within 2 min of it) use the intersection of each sit/stand period with the intervals. The 180-min cap is skipped where the desk signal covers the span. The covered range starts at the user's earliest stored interval ever (not just the one in the window); time before it counts by desk height as before. A user who is not sharing (switched off in Settings, so no live signal) is counted by desk height too, so opting out never zeroes the stats. The reminder is `null` after a backend restart until the person's first heartbeat arrives (for users with stored intervals ended within the break window). Without the table (SQL not run) there is one `console.warn` and everything counts by desk height.
- **Adaptive reward.** A reminder's 10-min window is only a loss if the person was at the desk for most of it (at most 2 min away). If they were away, it is left out of the learning (`rewardOutcome`), because nobody was there to stand up. `reminder_events.resolved` marks an event as final, so a left-out one is not looked at again; the stored intervals are loaded from the oldest pending event.
- **Without a signal** (sharing off, or an old client): the round-1 fallback. The route notes dashboard polls; a gap of `HEALTH_BREAK_MIN` or more is a break. The poll only comes from the dashboard page, so staying on another page for 10 min also counts as a break there.
- **Admin list.** `GET /api/presence` rows also have `desk` (`at_desk`, `away` for under 10 min away, `break` for 10 min or more) and `atDeskMinutes` (today). The admin page shows "At desk", "Away" and "On a break" plus the minutes.
- **Web defaults (on).** Activity sharing is on by default; the choice is kept per user in this browser, in memory if localStorage is blocked. Lock detection is never asked by itself: the first-run banner (shown once per user, on any page) and Settings have an "Allow lock detection" button. With IdleDetector allowed the browser sends its `userState` and `screenState` (locked means `locked`), plus `idleMs`, how long it was idle already, so away starts 5 min after the last input. A hidden tab is not idle. Without IdleDetector (not Chromium, or not allowed) an open browser counts as at the desk; a closed laptop or browser stops the beats and the server says away after 2 min. The banner and Settings say "HeightHub counts time only while you're at your desk. Your admin sees At desk / On a break / Away." with the off switch ("Count time only at my desk") next to it. Off removes the entry and sends nothing.

### Adaptive limit

With no routine, the sit limit adapts once the user has 10 resolved reminders. Arms are 30, 40, 50 and 60 min. The reward is "the desk reached standing height within 10 min of the reminder". Each arm has a Beta(1,1) prior plus its wins and losses, and one arm is picked by Thompson sampling (sample every Beta, take the highest) once per sitting bout, so the limit does not change between polls. It is kept in memory: a restart picks again.

Order of precedence for the sit limit: active routine, adaptive, personal limit (below), 45 min default. `reminder.source` says which one: `routine`, `adaptive`, `personal` or `default`.

Every non-routine sit reminder is logged in `reminder_events` (`backend/sql/003-reminder-events.sql`), once per bout, with the limit used. `stood_within_10` is filled in later from the `health` rows, when the event is more than 15 min old (10 min plus the 2 min settle time, so the row exists). Reminders that used the 45 min or personal limit count towards the 10 but not towards any arm. Before the SQL is run the table is missing: the backend warns once and keeps the old rules. `GET /api/stats` returns `adaptive: { bestMin }` (highest posterior mean) once adaptive, else `null`; the Stats page shows one line for it.

## Endpoints

`GET /api/health/:userId` (400 bad uuid, 503 without a database):

```json
{ "userId": "uuid", "position": "sitting", "since": "2026-11-30T08:00:00.000Z", "minutesInPosition": 52, "atDeskMinutes": 52,
  "reminder": { "action": "stand", "limitMinutes": 45, "minutesInPosition": 52, "source": "default" },
  "today": { "sittingMinutes": 40, "standingMinutes": 20 },
  "deskId": "cd:fb:1a:53:fb:e6", "standHeightMm": 1100,
  "lastMovedAt": "2026-11-30T08:00:00.000Z", "lastMovedMinutesAgo": 52 }
```

- `today` counts minutes at sitting and standing height from the first row recorded today. With no row today it counts from when the backend first saw the desk, if that was today, otherwise 0. A desk left low overnight therefore does not show hours at 09:00. "Today" starts at midnight in the backend's time zone (docker-compose sets `TZ` to `Europe/Copenhagen` unless `TZ` is set in `.env`; the day boundaries of the stats use it too).
- `reminder` is `null` when nothing is due. `lastMovedAt` is `null` until the desk has moved since the backend started.
- `deskId` and `standHeightMm` are for "Stand now": `PUT /api/desks/:deskId/position` with `{"position_mm": standHeightMm}`. The height is the active routine's standing preset (cm times 10, clamped to 680-1320 mm), else 1100 mm.

`GET /api/health/activity` returns one row per desk with a MAC address: `{deskId, manufacturer, lastMovedMinutesAgo}` (no height, no name, no reminder). Because a desk MAC identifies one person, this is a list of personal data for every worker, including people who never opted in to anything. It is only served when `ENABLE_USER_ADMIN_API=1` (the switch of the users admin routes, off by default) and answers 404 otherwise, and then only to admins (401 without a login, 403 for other roles). The admin page shows "moved N min ago" up to 10 min, "idle N min" after that, "no data" when null.

**Demo:** the admin lists need `ENABLE_USER_ADMIN_API=1` in `.env` (docker-compose passes it through, empty = off). The routes check the login and role (SCRUM-75), but keep it off on the VM until the site uses HTTPS: the login cookie travels in plain text over port 80.

`GET /api/health/:userId` needs a login, and only the person themselves may read it (403 for anybody else, admins included; 401 without a login). A `:userId` that is not a uuid is still 400.

## Presence signal

Answers one question for an admin: did this person use HeightHub recently? People who have not turned sharing off and sent a heartbeat in the last 30 min are listed; one with no beat for 30 min or more is listed as Away, not hidden.

- **Measured:** that the HeightHub tab is open and sending heartbeats, and, only where lock detection is allowed, the browser's idle state (no input for 5 min, from IdleDetector). The time the desk last moved (from the monitor) is used only for people who also have a fresh heartbeat. Input events themselves are not read.
- **Also sent, only if the person allowed it ("Allow lock detection" button, Chromium only):** whether this computer's screen is locked. The admin sees that as "Away".
- **Not measured:** which keys, any text, pointer coordinates, screenshots, other tabs or apps, where the person is. No history, no per-day totals, no ranking (the list is sorted by name).
- **Status rule** (`presenceStatus` in `healthLogic.js`): `unknown` without an app heartbeat, or one over 30 min old (desk movement alone never shows a person). Otherwise `active` if app input or a desk move is under 5 min old, else `idle`. `minutesAgo` counts from the newer of the two and `source` (`app` or `desk`) names it. Env: `HEALTH_ACTIVE_WINDOW_MIN` (5), `HEALTH_PRESENCE_STALE_MIN` (30).
- **Flow:** every 30 s the browser posts `{userId, state, idleMs?}` to `POST /api/presence/heartbeat` (`state` is `active`, `idle` or `locked`, default `active` for old clients; `idleMs` is how long it was idle already, so away starts exactly 5 min after the last input; 204, 400 for a bad uuid, body or state, 413 over 1 kB). Switching off sends `DELETE /api/presence/heartbeat` with the same body (204), which removes the entry at once. The backend keeps one timestamp per user in memory (at most 5000): the last `active` beat (the first beat counts as one). `idle` and `locked` beats feed the model but do not refresh it, so `minutesAgo` and the 30 min forgetting count from the last input. `GET /api/presence` returns `[{name, state, confidence, minutesAgo, desk, atDeskMinutes}]` (no user id; the admin page shows only `desk`, as "At desk", "Away" or "On a break", plus `atDeskMinutes` and the last signal; `state` and `confidence` come from the older presence model, see "Insights"). The stored intervals for all listed people are read in one query. The route is only mounted when `ENABLE_USER_ADMIN_API=1`.
- **Consent:** on by default, per user (see "Time at the desk"); Settings stores the switch under `heighthub.shareActivity.<userId>` in the browser and only the current user's flag is read. The key `heighthub.shareActivity.<userId>` set to `0` means off. While off, no listener is attached and nothing is sent. While on, the health card says "Your admin can see whether you are active."

## Insights

Migration, run by hand in Supabase **before deploying** the code: `backend/sql/001-health-height.sql` (adds `health.height_mm` if missing, 600-1400 or null; safe to run twice). The monitor writes the settled desk height on every row it inserts; old rows have null.

**`GET /api/stats/:userId?days=7|28`** (default 7, other values 400; 400 bad uuid, 503 no database). It is 28 days of personal history: only served when `ENABLE_USER_ADMIN_API=1` (404 otherwise), and only to the person themselves. `GET /api/heights/:userId` is always served, also only to the person themselves. Returns `goalMin`, `recommendation`, `days` (oldest first, today last, local server day: `{day, sittingMin, standingMin, transitions, goalMet}`), `streak` and `rhythm` (P(standing) per hour 08-18 over 28 days, Beta-Binomial, prior mean = overall stand ratio, strength 60 min).
- A single period counts at most 180 min (`dailySummary`): a desk left alone overnight or over a weekend does not add hours. The open last period of a day therefore counts up to 3 h after the last change.
- Streak: consecutive goal-met days ending yesterday, plus today if already met. Days with under 60 tracked min are skipped, they do not break it. The current `goalMin` is used for every day.

**Goal recommendation** (`recommendation`, `goalMin` = `recommendation.goalMin`; no stored goal yet):
- `baselineMin` = mean standing minutes over the last 7 tracked days (60 min or more tracked, today excluded). The sit limit below reads the sitting bouts of those same days. No data: goal 120, sit bout 30, "starting goal".
- `goalMin` = `clamp(round5(baseline * 1.15 + 10), 60, 240)`, plus 15 (cap 240) if the goal was met on 5 or more of those days. With 1 or fewer days met there is no extra step. A gradual step above what the person does, never a jump to 4 h.
- `sitBoutMin` = `clamp(round5(median sitting bout of those 7 tracked days * 0.8), 20, 45)`. `GET /api/health/:userId` uses it as the reminder limit when there is no active routine and there is data; otherwise the 45 min default stays. The value is cached per user for 10 min (memory, at most 5000 users), so new data shows up in the reminder limit after up to 10 min.
- Anchors: Buckley et al. 2015 (Br J Sports Med) expert statement: build up to 2 h/day standing or light activity, then 4 h, over an 8 h day. Cornell ergonomics 20-8-2 (20 min sit, 8 stand, 2 move). Break sitting at least every 30 min. The 1.15 step, the +10 and the 0.8 are our choices, not from those sources.

**`GET /api/heights/:userId`** returns `{sit, stand, previousMm}`. `sit` and `stand` are `{mm, n}`: the mode of a Gaussian KDE (bandwidth 15 mm, 5 mm grid, 600-1400 mm (the column's range), `simple-statistics`) over the heights stored in the last 30 days, `null` under 3 samples. `previousMm` is the newest recorded height more than 20 mm from the desk's current one (the monitor's last reading, else the newest stored), or null. Heights are only stored when the position changes, so a small adjustment inside one position is not learned.

**Presence model** (`hmmStep`, `presenceDecision`): states away, active, idle; one filter step per user every 30 s (`PRESENCE_TICK_MS` for tests), memory only. Observations: the app state of the last heartbeat and "desk moved since the last tick"; no heartbeat is a missing observation (likelihood 1). A state is shown only at posterior 0.8 or more, `uncertain` below 0.6 or after 4 ticks (2 min) without a heartbeat (the filter alone would still say "active" 0.64 after 5 min). `confidence` is the posterior of the shown state. The numbers are hand-set, not fitted to data.
- Check on synthetic sessions: `node scripts/presence-eval.js [--seed 1] [--sessions 300]` prints the confusion matrix. The generator is our own model of people and noise, so it shows the filter copes with that noise, not how it does on real people. Weak spot: someone idle at the desk is often shown as away or uncertain, and a false "desk moved" plus a locked screen reads as idle.
- Never read the state as "not working": away only means no input and a locked or silent app.

**Demo data:** `DATABASE_URL=... node scripts/seed-demo.js --user <uuid> [--user <uuid>] [--days 28] [--seed 1] [--write] [--replace]` is a dry run unless `--write` is given; it then writes fake health rows with heights for the given users only (personas sit-heavy, balanced, stander in turn; they get different goals). It refuses without `--user`, and stops if the user already has rows in the window unless `--replace`, which prints how many rows it will delete per user. Seed only dedicated demo accounts: do not give it the id of a real person, the rows would look like their history.

## Anomalies

`GET /api/maintenance/anomalies` (needs `ENABLE_USER_ADMIN_API=1`, 404 otherwise) lists desks that need a look: `[{ deskId, name, metric, value, median, z, day, reason }]`. The card "Needs attention" on the maintenance desks page shows it and hides itself when the list is empty or the call fails.

- **Data.** `desk_usage_daily` (`backend/sql/002-desk-usage-daily.sql`) holds one row per desk and server-local day (TZ is Europe/Copenhagen in compose): the simulator's running `sitStandCounter` and `activationsCounter`, and the number of entries in `lastErrors`. The backend writes it at start and hourly (the last run of a day wins, so it lands within an hour of midnight). Until the SQL is run the endpoint returns only the stuck flags.
- **Method.** For each desk yesterday is compared with the 14 days before it, for three values: sit/stand moves that day (difference of the running total), activations that day, and error count. Robust z = 0.6745 * (x - median) / MAD. Flagged when |z| > 3.5, so unusually quiet days count too. If the MAD is 0 (most days identical) it flags a difference of more than 2 from the median, up or down.
- A desk whose newest row is older than yesterday gets no flag. The reason reads "only N ... yesterday, usually M" when below the median (M rounded to a whole number). **Needs at least 7 earlier days** with a value, otherwise nothing is flagged. A day after a missing day, or after a counter that went down (desk restart), has no sit/stand or activation value.
- **Stuck.** When the backend moves a desk (`PUT /api/desks/:id/position`) it checks once, after |distance| / 32 mm/s + 5 s (+ 1 s), whether the desk is within 2 mm of the target. If not, the desk is flagged `stuck` until its next move. A newer move of the same desk cancels the earlier check, and a later check that finds the desk at its target clears the flag. The flag is in memory and is lost on restart.
- **Limits.** The error count is the length of the simulator's `lastErrors` list when the snapshot ran, not errors per day: the list is a rolling window, so the number can stay high after a burst. Desks have no name in the database, so `name` is the simulator's desk name, or `null` when that lookup fails. A desk moved by the Pico directly at the simulator, not through this backend, is not checked for stuck. Z-scores on small integer counts are coarse; the thresholds are not tuned on real data.

## GDPR

On by default, with a notice in Settings and on first run, and an off switch right next to it; switching off at any time deletes the live entry and stops sending. Purpose: count time at the desk for the person's own reminders and goals, and let an admin see At desk / On a break / Away. Data minimisation: a state word every 30 s, no content; stored as start and end times of at-desk intervals only, no states and no reasons. Retention: the live entry is in memory, dropped after 30 minutes without a heartbeat. Intervals older than 90 days are deleted at backend start and then daily; before that they stay until the person deletes their data (they are in the export and in `DELETE /api/users/:id/data`) or the user is deleted (cascade). Transparency: Settings lists what is sent (including the screen-lock state when detection is allowed) and who sees it. Sit and stand minutes tied to a named person could be argued to be wellbeing data; they are not medical data, but treat them with the same care.

## Limits

- Being at the desk comes from the browser: a person with the app closed, or sharing off, has no signal. Then the stats count desk height time and the reminder uses the dashboard-poll fallback. Desk movement alone never counts as presence.
- Last-moved is in memory: it resets when the backend restarts and is `null` until the next movement.
- After a restart the loop continues from the last `health` row; downtime counts as one continuous period.
- Only desks with both a `mac_address` and a `user_id` are tracked. One poll per desk per interval, not load-tested.
- The heartbeat needs the person's own login: a `userId` in the body that is not the logged-in person's is 403, so nobody can forge or erase somebody else's presence.
- About 5000 random uuids evict real entries from the memory (the nginx rate limit makes that slow). Spraying uuids therefore also removes real people from the admin list.
- The screen-lock permission (IdleDetector) belongs to the browser profile, not to the person: someone else using the same profile has it too, and it is not tied to the Settings switch of a given account.
- Run `backend/sql/001-health-height.sql` before deploying the code. Until then the monitor still records positions (without heights, with one warning in the log), and heights and favourite heights stay empty.
- Consent is scoped to the browser until the server flag exists: another browser or a script is not bound by it.
- Health, heights and stats are for the person themselves only. Admins can't read them either: no page needs it, and it is personal health data.
- Without IdleDetector an open browser always counts as at the desk, even when nobody is there, until the browser or laptop closes (then 2 min). With it, the browser's own idle detection decides.
- nginx access logs contain user uuids, from the 5 s dashboard poll.
- The DB route tests need `TEST_DATABASE_URL` (a local `*_test` database) and are skipped without it. CI now starts a throwaway Postgres service and sets it, but that workflow change has not run on GitHub yet.
- The dashboard reads the user id from the saved login; the dev-only demo login id is not a uuid, so with it the card shows a quiet "no health data" line. A Google login gives a real uuid.

## Login and role checks (SCRUM-75)

Every rule is in one list, "Who may call what" in `backend/src/server.js` (checks in `backend/src/middleware/roles.js`, overview in `backend/README.md`). What was planned here, and what was done:

1. Done: `GET /api/presence` and `GET /api/health/activity` are admins only. The `ENABLE_USER_ADMIN_API` gate stays for now: removing it is a separate decision, best together with HTTPS on the VM.
2. Done: `GET /api/health/:userId`, `GET /api/stats/:userId` and `GET /api/heights/:userId` are for the person themselves. No admin override (no page needs it; one word in server.js if the team wants it). Stats keep the gate, like 1.
3. Done, a little differently: `POST` and `DELETE /api/presence/heartbeat` need a login, and the body's `userId` must be the logged-in person's (403 otherwise). Same protection, and the web app did not have to change.
4. Open: `PUT /api/desks/:id/position` (and the desk reads the Pico uses) still need no login. Locking them needs desk ownership checks and a device token for the Pico: a team decision.
5. Open: consent on the server: `users.share_activity boolean not null default false`, toggled by `PATCH /api/me`, heartbeat answers 403 while false, `GET /api/presence` filters on it, then remove the localStorage switch.

## Not built

Reminder escalation levels, snooze/repeat (needs stored state and a POST), a demo-timings badge.

## My data (export and delete)

Only served when `ENABLE_USER_ADMIN_API=1` (404 otherwise), and only to the person themselves or an admin acting for them (401 without a login, 403 for anybody else).

- `GET /api/users/:userId/export` (GDPR art. 15 and 20): a JSON download (`Content-Disposition: attachment`) with `account`, `presets`, `routines`, `positionHistory`, `presenceIntervals` (empty before `005-presence-intervals.sql` is run) and `reminderEvents` (empty before `003-reminder-events.sql` is run). Dates are ISO 8601. 400 bad uuid, 404 unknown user.
- `DELETE /api/users/:userId/data` (art. 17) with body `{"confirm":"DELETE"}` (400 without it): in one transaction, deletes the user's health rows, reminder events and presence intervals. Presets, routines, the account and the desk assignment stay (settings, not history). Returns `{"deleted":{"health":n,"reminderEvents":n,"presenceIntervals":n}}`.
- What it does not cover: `desk_usage_daily` holds desk-level counters (a desk, not a person), so it is not part of the export or the delete. New health rows start again while the desk stays assigned. Reminder events are only logged while the dashboard is polled (a person who does not have it open is not logged, a known bias in the adaptive stats). Deleting also drops the user's cached limit and bout in memory.
- Settings page, "Your data": "Download my data" and "Delete my history" (second click within 5 s confirms). The section is hidden when the API answers 404.
