import { Router } from 'express';
import { pool } from '../db.js';
import { UUID } from '../repositories/helpers.js';
import { getLastHealth, getHealthWithPrevious } from '../repositories/health.js';
import { getActiveRoutine } from '../repositories/routines.js';
import { getAllDesks, getDeskByUser } from '../repositories/desks.js';
import { getPresetById } from '../repositories/presets.js';
import { atDeskSince, DEFAULTS, dueReminder, minutesBetween, noteSeen, standTargetMm } from '../services/healthLogic.js';
import { deskLabel } from '../services/atDesk.js';
import { buildStats, dayStarts, HISTORY_DAYS } from '../services/insights.js';

// GET /api/health/:userId and GET /api/health/activity. Never calls the simulator, so it works while it is down.
// The personal sit limit reads HISTORY_DAYS of rows and the dashboard polls every 5 s, so it is cached for 10 min.
const LIMIT_TTL_MS = 10 * 60_000;
const MAX_CACHED = 5000;
const sitLimits = new Map(); // userId -> { at, sitBoutMin (null = no data yet) }
const seen = new Map(); // userId -> { lastSeenAt, breakEndedAt }: when the dashboard last polled, see noteSeen

// Called when a user's data is erased, so the next poll does not reuse a limit worked out from it.
export function forgetUser(userId) {
  sitLimits.delete(userId);
  seen.delete(userId);
}

export function healthRouter(monitor, config, { atDesk = null } = {}) {
  const router = Router();
  async function personalSitMin(userId, now) {
    const hit = sitLimits.get(userId);
    if (hit && now - hit.at < LIMIT_TTL_MS) return hit.sitBoutMin;
    const from = dayStarts(now, HISTORY_DAYS)[0];
    const rec = buildStats(await getHealthWithPrevious(userId, new Date(from)), now, 7).recommendation;
    const sitBoutMin = rec.baselineMin == null ? null : rec.sitBoutMin;
    sitLimits.delete(userId);
    sitLimits.set(userId, { at: now, sitBoutMin });
    if (sitLimits.size > MAX_CACHED) sitLimits.delete(sitLimits.keys().next().value);
    return sitBoutMin;
  }

  // One row per desk: when it last moved. Not meant as anonymous: a desk belongs to one person (desks.user_id is
  // unique), so this is personal data: admins only, and 404 unless ENABLE_USER_ADMIN_API=1 (both in server.js).
  // Movement is shown for every desk, also when the person does not share activity (the desk map needs it).
  router.get('/activity', async (_req, res) => {
    if (!pool) return res.status(503).json({ error: 'Database not configured' });
    try {
      const now = Date.now();
      const moved = monitor.lastMovedByMac();
      const desks = (await getAllDesks()).filter((d) => d.mac_address);
      res.json(
        desks.map((d) => {
          const at = moved.get(d.mac_address) ?? null;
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
      const [last, routine, todayRows, desk] = await Promise.all([
        live?.position ? null : getLastHealth(userId),
        getActiveRoutine(userId),
        getHealthWithPrevious(userId, new Date(startOfDay)),
        getDeskByUser(userId),
      ]);
      const period = live?.position ? live : last && { position: last.position, since: new Date(last.recorded_at).getTime() };
      // Sit limit: the routine's, else the person's own (from their sitting bouts, once there is data), else the default
      const sitting = period?.position === 'sitting';
      const minutes = (!routine && sitting && (await personalSitMin(userId, now))) || config.defaultSitMin;
      const limits = routine ? config : { ...config, defaultSitMin: minutes };
      const today = minutesBetween(todayRows, startOfDay, now, live?.firstSeenAt);
      const standing = routine?.standing_preset_id ? await getPresetById(routine.standing_preset_id) : null;
      const lastMovedAt = live?.lastMovedAt ?? null;
      // The clock restarts after a break. With a presence signal (heartbeats): a break seen in the live record, and 0
      // during one. Without one (sharing off): a gap in dashboard polling is a break.
      const breakMin = config.breakMin ?? DEFAULTS.breakMin;
      const visit = noteSeen(seen.get(userId), now, breakMin);
      seen.delete(userId);
      seen.set(userId, visit);
      if (seen.size > MAX_CACHED) seen.delete(seen.keys().next().value);
      // a record without a beat for presenceStaleMin is ignored, as in the admin list (sharing off in another browser)
      const staleMs = (config.presenceStaleMin ?? DEFAULTS.presenceStaleMin) * 60_000;
      const beat = atDesk?.get(userId);
      const rec = beat && now - beat.lastBeatAt <= staleMs ? beat : null;
      const onBreak = rec && deskLabel(rec, now, breakMin) === 'break';
      const deskSince = period && (onBreak ? now : atDeskSince(period.since, rec ? rec.breakEndedAt : visit.breakEndedAt));
      const reminder = dueReminder(period && { ...period, since: deskSince }, routine, now, limits);
      res.json({
        userId,
        position: period?.position ?? null,
        since: period ? new Date(period.since).toISOString() : null,
        minutesInPosition: period ? Math.max(0, Math.floor((now - period.since) / 60_000)) : null, // not negative if the row's clock is ahead
        atDeskMinutes: period ? Math.max(0, Math.floor((now - deskSince) / 60_000)) : null, // time at the desk since the position changed or the last break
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
