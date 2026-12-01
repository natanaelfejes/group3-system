import { Router } from 'express';
import { pool } from '../db.js';
import { UUID } from '../repositories/helpers.js';
import { getLastHealth, getHealthWithPrevious } from '../repositories/health.js';
import { getActiveRoutine } from '../repositories/routines.js';
import { getAllDesks, getDeskByUser } from '../repositories/desks.js';
import { getPresetById } from '../repositories/presets.js';
import { atDeskSince, DEFAULTS, dueReminder, minutesBetween, noteSeen, standTargetMm } from '../services/healthLogic.js';
import { atDeskStretch } from '../services/atDesk.js';
import { getBounds } from '../repositories/presenceIntervals.js';
import { loadDesk, loadIntervals } from '../services/deskData.js';
import { chooseArm, MIN_RESOLVED, sitLimit } from '../services/adaptive.js';
import { getArmStats, recordReminder } from '../repositories/reminderEvents.js';
import { buildStats, dayStarts, HISTORY_DAYS, MAX_PERIOD_MIN } from '../services/insights.js';

// ===== GET /api/health/:userId and GET /api/health/activity =====
// Current reminder, today's sitting and standing minutes, and when the desk last moved.
// Reads the database and the monitor's memory only, never the simulator, so it works while the simulator is down.
// See docs/health-logic.md.
// The personal sit limit needs HISTORY_DAYS of rows and the dashboard polls every 5 s, so it is cached per user for
// 10 min (memory only, at most 5000 users like presence).
const LIMIT_TTL_MS = 10 * 60_000;
const MAX_CACHED = 5000;
const sitLimits = new Map(); // userId -> { at, sitBoutMin (null = no data yet) }
const seen = new Map(); // userId -> { lastSeenAt, breakEndedAt }: when the dashboard last polled, see noteSeen
const bouts = new Map(); // userId -> { since, arm (null = not adaptive), recorded }: one limit per sitting bout

const STARTED_AT = Date.now();

// Called when a user's data is erased, so the next poll does not reuse a limit or arm worked out from it.
export function forgetUser(userId) {
  sitLimits.delete(userId);
  bouts.delete(userId);
  seen.delete(userId);
}


export function healthRouter(monitor, config, { adminApi = false, atDesk = null, presence = null } = {}) {
  const router = Router();
  async function personalSitMin(userId, now) {
    const hit = sitLimits.get(userId);
    if (hit && now - hit.at < LIMIT_TTL_MS) return hit.sitBoutMin;
    const from = dayStarts(now, HISTORY_DAYS)[0];
    const rec = buildStats(await getHealthWithPrevious(userId, new Date(from)), now, 7, await loadDesk(atDesk, userId, from, now)).recommendation;
    const sitBoutMin = rec.baselineMin == null ? null : rec.sitBoutMin;
    sitLimits.delete(userId);
    sitLimits.set(userId, { at: now, sitBoutMin });
    if (sitLimits.size > MAX_CACHED) sitLimits.delete(sitLimits.keys().next().value);
    return sitBoutMin;
  }

  // The adaptive arm for this sitting bout (null until the user has MIN_RESOLVED resolved reminders, or without the
  // reminder_events table). Chosen once per bout so the limit does not change between polls. Lost on restart.
  async function boutFor(userId, since) {
    const hit = bouts.get(userId);
    if (hit?.since === since) return hit;
    const stats = await getArmStats(userId, { loadDesk: (from) => loadDesk(atDesk, userId, from, Date.now()) });
    const bout = { since, arm: stats && stats.resolved >= MIN_RESOLVED ? chooseArm(stats.arms) : null, recorded: false };
    bouts.delete(userId);
    bouts.set(userId, bout);
    if (bouts.size > MAX_CACHED) bouts.delete(bouts.keys().next().value);
    return bout;
  }

  // One row per desk: when it last moved. Not meant as anonymous: a desk belongs to one person (desks.user_id is
  // unique), so this is personal data. Because there is no auth yet it is only served when ENABLE_USER_ADMIN_API=1
  // (the same switch as the users admin routes), otherwise 404. A desk whose person does not share activity
  // (no presence entry) gets lastMovedMinutesAgo null, so opting out hides the desk's movement too. It must go behind the admin role once auth is merged.
  router.get('/activity', async (_req, res) => {
    if (!adminApi) return res.status(404).json({ error: 'Not found' });
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    try {
      const now = Date.now();
      const moved = monitor.lastMovedByMac();
      const desks = (await getAllDesks()).filter((d) => d.mac_address);
      const sharing = new Set((presence?.all() ?? []).map(([userId]) => userId));
      res.json(
        desks.map((d) => {
          const at = d.user_id && !sharing.has(d.user_id) ? null : (moved.get(d.mac_address) ?? null);
          return { deskId: d.mac_address, manufacturer: d.manufacturer, lastMovedMinutesAgo: at === null ? null : Math.floor((now - at) / 60_000) };
        }),
      );
    } catch (err) {
      console.error(`Health activity error: ${err.message || err.code}`);
      res.status(503).json({ error: 'Health data not available' });
    }
  });

  router.get('/:userId', async (req, res) => {
    const userId = String(req.params.userId).toLowerCase();
    if (!UUID.test(userId)) return res.status(400).json({ error: 'userId must be a uuid' });
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    try {
      const now = Date.now();
      const startOfDay = new Date(now).setHours(0, 0, 0, 0);
      const live = monitor.snapshot(userId);
      let period = live?.position ? live : null;
      if (!period) {
        const last = await getLastHealth(userId);
        if (last) period = { position: last.position, since: new Date(last.recorded_at).getTime() };
      }
      const routine = await getActiveRoutine(userId);
      // No routine: the sit limit comes from the person's own sitting bouts, once there is data (docs/health-logic.md)
      const sitting = period?.position === 'sitting';
      const bout = !routine && sitting ? await boutFor(userId, period.since) : null;
      const personalMin = routine ? null : await personalSitMin(userId, now);
      const { minutes, source } = sitLimit({ routine, adaptiveArm: bout?.arm, personalMin }, config.defaultSitMin);
      const limits = routine ? config : { ...config, defaultSitMin: minutes, sitSource: source };
      const today = minutesBetween(await getHealthWithPrevious(userId, new Date(startOfDay)), startOfDay, now, live?.firstSeenAt, await loadDesk(atDesk, userId, startOfDay, now));
      const desk = await getDeskByUser(userId);
      const standing = routine?.standing_preset_id ? await getPresetById(routine.standing_preset_id) : null;
      // Same rule as /activity: no presence entry (opted out) hides the desk's movement.
      const lastMovedAt = !presence || presence.has(userId) ? (live?.lastMovedAt ?? null) : null;
      // The clock only counts time at the desk. With a presence signal (heartbeats): the at-desk intervals, a short
      // absence pauses it and a break resets it. Without one (sharing off): a gap in dashboard polling is a break.
      const breakMin = config.breakMin ?? DEFAULTS.breakMin;
      const visit = noteSeen(seen.get(userId), now, breakMin);
      seen.delete(userId);
      seen.set(userId, visit);
      if (seen.size > MAX_CACHED) seen.delete(seen.keys().next().value);
      let atDeskMs = null;
      let list = null;
      if (period) {
        list = atDesk?.known(userId) ? await loadIntervals(atDesk, userId, period.since, now) : null;
        atDeskMs = list ? atDeskStretch(list, period.since, now, breakMin * 60_000).atDeskMs : now - atDeskSince(period.since, visit.breakEndedAt);
      }
      const deskSince = period ? now - atDeskMs : null;
      // Backend just restarted (first break window only, so there is no query per poll later, and people who turned
      // sharing off get the desk-height rule): wait for the first heartbeat instead of counting the gap as desk time
      const last = atDesk && now - STARTED_AT < breakMin * 60_000 && !atDesk.known(userId) ? (await getBounds(userId))?.last : null;
      const waitingForBeat = last != null && now - last < breakMin * 60_000;
      const reminder = waitingForBeat ? null : dueReminder(period && { ...period, since: deskSince }, routine, now, limits);
      // First poll after the reminder is due: log it (fired_at is when it became due, so a repeat is a no-op).
      // Not for a long bout with no stored desk time: nobody was there to stand.
      if (reminder && bout && !bout.recorded && (list || (now - period.since) / 60_000 <= MAX_PERIOD_MIN)) {
        await recordReminder(userId, new Date(deskSince + reminder.limitMinutes * 60_000), reminder.limitMinutes)
          .then(() => { bout.recorded = true; })
          .catch((err) => console.error(`Reminder log error: ${err.message || err.code}`));
      }
      res.json({
        userId,
        position: period?.position ?? null,
        since: period ? new Date(period.since).toISOString() : null,
        minutesInPosition: period ? Math.max(0, Math.floor((now - period.since) / 60_000)) : null, // not negative if the row's clock is ahead
        atDeskMinutes: period ? Math.max(0, Math.floor(atDeskMs / 60_000)) : null, // time at the desk since the position changed or the last break
        reminder,
        // the sit limit in minutes while sitting (for the dashboard countdown), else null
        limitMinutes: (sitting && (routine ? routine.sit_minutes : minutes)) || null,
        today,
        // for the "stand now" button: PUT /api/desks/:deskId/position with { position_mm: standHeightMm }
        deskId: desk?.mac_address ?? null,
        standHeightMm: standTargetMm(standing),
        lastMovedAt: lastMovedAt && new Date(lastMovedAt).toISOString(),
        lastMovedMinutesAgo: lastMovedAt && Math.floor((now - lastMovedAt) / 60_000),
      });
    } catch (err) {
      console.error(`Health status error: ${err.message || err.code}`);
      res.status(503).json({ error: 'Health data not available' });
    }
  });

  return router;
}
