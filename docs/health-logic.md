# Health logic (sit/stand tracking and reminders)

The backend works out from desk height whether a user is sitting or standing, saves the periods in the `health` table, and says when it is time to change position. The pure decision code is `backend/src/services/healthLogic.js`; the loop that polls desks is `backend/src/services/healthMonitor.js`.

## Sitting or standing

The desk gives a height in mm (680 to 1320 on the simulator). A height is classified with a threshold and a buffer around it (hysteresis):

- at or above threshold + buffer: standing
- at or below threshold - buffer: sitting
- in between (the dead band): no change of opinion, the previous class stays

A change of position only counts when the desk has stopped (height moved by no more than 5 mm since the last poll) and has stayed in the new class for the settle time. Any movement, or any return to the old class, restarts the wait. So a short bump, a flicker around the threshold, or a slow drift inside the dead band never writes a row. When a change counts, the new period starts at the moment the desk arrived, not when the settle time ended.

| Setting | Default | Env variable | Why |
|---|---|---|---|
| Threshold | 900 mm | `HEALTH_THRESHOLD_MM` | Between a typical sitting height (about 720 mm) and a typical standing height (about 1100 mm), and inside the real range 680-1320 mm. |
| Buffer | 30 mm | `HEALTH_BUFFER_MM` | Dead band 870-930 mm: wider than sensor noise and small adjustments, narrow enough that real sit and stand heights are far outside it. |
| Settle time | 120 s | `HEALTH_SETTLE_S` | "A couple of minutes": long enough to ignore a short bump or someone testing the desk, short enough that a real change is logged quickly. |
| Poll interval | 10 s | `HEALTH_POLL_MS` (ms) | The desk moves 32 mm/s, so a full travel (640 mm) takes 20 s: a 10 s poll sees every movement, and the settle time is 12 polls. |
| Movement tolerance | 5 mm | not configurable | Smaller than any deliberate adjustment, larger than rounding noise. |

## Reminders

A reminder is due when the current period is longer than its limit:

- User has an active routine: sitting limit = `sit_minutes`, standing limit = `stand_minutes`. Sitting too long says "stand up", standing too long says "sit down".
- No active routine: sitting limit 45 min (`HEALTH_DEFAULT_SIT_MIN`), no standing limit.

Escalation: `level` is 1 when the limit is reached and goes up one for every 15 minutes over it (`HEALTH_ESCALATE_MIN`), up to 3, so the dashboard can start gentle and get firmer. It is computed from the period start like the rest.

The reminder is stateless: it is computed from the period start, so it survives a restart and needs no extra table.

## Presence

The backend only sees desk movement, not whether someone is at the desk. The endpoint therefore reports only `lastMovedAt` and `lastMovedMinutesAgo` ("last moved X min ago"). It is `null` until the loop has seen the desk move since the backend started.

## Endpoint

`GET /api/health/:userId` (no auth yet, like the other `/api/desks` routes; PR #13 owns auth). It reads the database and the loop's memory only, it never calls the simulator, so it answers while the simulator is down.

```json
{
  "userId": "uuid",
  "position": "sitting",
  "since": "2026-11-30T08:00:00.000Z",
  "minutesInPosition": 52,
  "reminder": { "action": "stand", "level": 1, "limitMinutes": 45, "minutesInPosition": 52, "source": "default" },
  "today": { "sittingMinutes": 130, "standingMinutes": 20, "standGoalPct": 16 },
  "lastMovedAt": "2026-11-30T08:00:00.000Z",
  "lastMovedMinutesAgo": 52
}
```

`today.standGoalPct` is the share of a daily standing goal (120 min, `HEALTH_STAND_GOAL_MIN`) reached, capped at 100. `reminder` is `null` when nothing is due. `position` is `null` when the user has no health rows yet. 400 for a bad uuid, 503 without `DATABASE_URL`. "Today" starts at midnight in the backend's time zone (set `TZ` in the container if it should not be UTC).

## Limits

- The loop only tracks desks that have both a `mac_address` and a `user_id` in the `desks` table.
- After a restart the loop continues from the user's last `health` row. If the backend was down for hours, that period is counted as continuous.
- Periods are saved with the time the desk arrived (`recorded_at`), so sitting minutes add up without a gap.

## Not built

- Daily streak: needs a rule for what counts as a good day and a multi-day query; the stand goal percentage shows the same idea for today.
- Snooze and repeat: needs a stored "snoozed until" (a new table or column) and a POST endpoint. Escalation levels give the same gentle-to-firm effect with no state.
- Presence ("is someone at the desk"): not knowable from desk movement, see Presence.
- Writing `desks.last_height` and the `errors` table: not part of this ticket.
- Frontend display of the reminder: not part of this ticket.

## Environment variables

`HEALTH_LOOP=0` turns the loop off (it only runs with `DATABASE_URL`). The others are in the tables above: `HEALTH_POLL_MS`, `HEALTH_THRESHOLD_MM`, `HEALTH_BUFFER_MM`, `HEALTH_SETTLE_S`, `HEALTH_DEFAULT_SIT_MIN`, `HEALTH_ESCALATE_MIN` (default 15), `HEALTH_STAND_GOAL_MIN` (default 120). Missing, empty, zero or non-numeric values fall back to the default.
