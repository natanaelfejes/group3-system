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

// Reads the database and the monitor's memory only, so it works while the simulator is down.
const MAX_CACHED = 5000;
const seen = new Map(); // userId -> { lastSeenAt, breakEndedAt }: when the dashboard last polled, see noteSeen

const STARTED_AT = Date.now();

// Called when a user's data is erased.
export function forgetUser(userId) {
  seen.delete(userId);
}

export function healthRouter(monitor, config, { adminApi = false, atDesk = null } = {}) {
  const router = Router();
  // One row per desk: when it last moved. Not meant as anonymous: a desk belongs to one person (desks.user_id is
  // unique), so this is personal data: admins only (checked in server.js), and 404 unless ENABLE_USER_ADMIN_API=1.
  // Movement is shown for every desk, also when the person does not share activity (the desk map needs it).
  router.get('/activity', async (_req, res) => {
    if (!adminApi) return res.status(404).json({ error: 'Not found' });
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
      let period = live?.position ? live : null;
      if (!period) {
        const last = await getLastHealth(userId);
        if (last) period = { position: last.position, since: new Date(last.recorded_at).getTime() };
      }
      const routine = await getActiveRoutine(userId);
      const sitting = period?.position === 'sitting';
      const today = minutesBetween(await getHealthWithPrevious(userId, new Date(startOfDay)), startOfDay, now, live?.firstSeenAt, await loadDesk(atDesk, userId, startOfDay, now));
      const desk = await getDeskByUser(userId);
      const standing = routine?.standing_preset_id ? await getPresetById(routine.standing_preset_id) : null;
      const lastMovedAt = live?.lastMovedAt ?? null;
      // The clock counts only time at the desk; without heartbeats a gap in polling is a break.
      const breakMin = config.breakMin ?? DEFAULTS.breakMin;
      const visit = noteSeen(seen.get(userId), now, breakMin);
      if (seen.size >= MAX_CACHED) seen.clear(); // rare: everyone just starts a fresh break clock
      seen.set(userId, visit);
      let atDeskMs = null;
      if (period) {
        const list = atDesk?.known(userId) ? await loadIntervals(atDesk, userId, period.since, now) : null;
        atDeskMs = list ? atDeskStretch(list, period.since, now, breakMin * 60_000).atDeskMs : now - atDeskSince(period.since, visit.breakEndedAt);
      }
      const deskSince = period ? now - atDeskMs : null;
      // Just restarted: wait for the first heartbeat instead of counting the gap as desk time.
      const last = atDesk && now - STARTED_AT < breakMin * 60_000 && !atDesk.known(userId) ? (await getBounds(userId))?.last : null;
      const waitingForBeat = last != null && now - last < breakMin * 60_000;
      const reminder = waitingForBeat ? null : dueReminder(period && { ...period, since: deskSince }, routine, now, config);
      res.json({
        userId,
        position: period?.position ?? null,
        since: period ? new Date(period.since).toISOString() : null,
        minutesInPosition: period ? Math.max(0, Math.floor((now - period.since) / 60_000)) : null, // not negative if the row's clock is ahead
        atDeskMinutes: period ? Math.max(0, Math.floor(atDeskMs / 60_000)) : null, // time at the desk since the position changed or the last break
        reminder,
        // the sit limit in minutes while sitting (for the dashboard countdown), else null
        limitMinutes: (sitting && (routine ? routine.sit_minutes : config.defaultSitMin)) || null,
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
