// Tests for src/services/healthLogic.js and healthMonitor.js. No database, no network, fake clock.
// Run with: npm test (in backend/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atDeskSince, noteSeen, createTracker, dueReminder, standTargetMm, minutesBetween, configFromEnv, DEFAULTS } from '../src/services/healthLogic.js';
import { createMonitor, startLoop } from '../src/services/healthMonitor.js';
import { runCases } from './cases.js';
import { sitLimit } from '../src/services/adaptive.js';

const POLL_S = 10; // the default poll interval
const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 30, 8, 0, 0);

// Feeds heights to a tracker, one per poll, on a fake clock. Returns the confirmed changes.
function run(heights, seed = null) {
  let t = T0;
  const tracker = createTracker({ now: () => t }, seed);
  const changes = [];
  for (const h of heights) {
    const change = tracker.observe(h);
    if (change) changes.push({ ...change, at: t });
    t += POLL_S * 1000;
  }
  return { changes, tracker, end: t };
}
const hold = (mm, seconds) => Array(seconds / POLL_S).fill(mm);

test("The posture tracker confirms sitting or standing only after the settle time, and noise never flips it.", () => runCases([
  ['sitting is confirmed after the settle time, period starts at arrival', () => {
    const { changes } = run(hold(720, 300));
    assert.equal(changes.length, 1);
    assert.deepEqual([changes[0].position, changes[0].since, changes[0].at], ['sitting', T0, T0 + DEFAULTS.settleMs]);
  }],
  ['a real change to standing counts once the desk has stopped for the settle time', () => {
    // 10 min sitting, travel up (about 20 s), then stay
    const { changes } = run([...hold(720, 600), 1040, 1100, ...hold(1100, 300)]);
    assert.deepEqual(changes.map((c) => c.position), ['sitting', 'standing']);
    const arrival = T0 + 600_000 + 10_000; // first poll at 1100 (the desk stopped)
    assert.equal(changes[1].since, arrival);
    assert.equal(changes[1].at, arrival + DEFAULTS.settleMs);
  }],
  ['noise: a short bump up is ignored', () => {
    const { changes } = run([...hold(720, 300), ...hold(1100, 60), ...hold(720, 300)]);
    assert.deepEqual(changes.map((c) => c.position), ['sitting']);
  }],
  ['noise: a bump that lasts almost the settle time is ignored', () => {
    const { changes } = run([...hold(720, 300), ...hold(1100, DEFAULTS.settleMs / 1000 - POLL_S), ...hold(720, 300)]);
    assert.deepEqual(changes.map((c) => c.position), ['sitting']);
  }],
  ['noise: flicker around the threshold inside the dead band is ignored', () => {
    const flicker = Array.from({ length: 180 }, (_, i) => (i % 2 ? 905 : 895)); // 30 min
    const { changes } = run([...hold(720, 300), ...flicker]);
    assert.deepEqual(changes.map((c) => c.position), ['sitting']);
  }],
  ['noise: flicker that crosses the whole dead band every poll never settles', () => {
    const flicker = Array.from({ length: 180 }, (_, i) => (i % 2 ? 940 : 860));
    const { changes } = run([...hold(720, 300), ...flicker]);
    assert.deepEqual(changes.map((c) => c.position), ['sitting']);
  }],
  ['noise: slow drift up to the edge of the dead band is ignored', () => {
    const drift = Array.from({ length: 100 }, (_, i) => 720 + i * 2); // 720 .. 918 mm, 2 mm per poll
    const { changes } = run([...hold(720, 300), ...drift, ...hold(918, 1800)]);
    assert.deepEqual(changes.map((c) => c.position), ['sitting']);
  }],
  ['slow drift past the buffer counts after the settle time, measured from the crossing', () => {
    const drift = Array.from({ length: 120 }, (_, i) => 800 + i * 2); // 800 .. 1038 mm, 2 mm per poll
    const { changes } = run([...hold(720, 300), ...drift, ...hold(1038, 300)]);
    assert.deepEqual(changes.map((c) => c.position), ['sitting', 'standing']);
    const crossing = T0 + 300_000 + 10_000 * drift.findIndex((h) => h >= 930);
    assert.equal(changes[1].since, crossing);
  }],
  ['a desk that keeps moving never confirms a change', () => {
    const moving = Array.from({ length: 60 }, (_, i) => 1000 + (i % 2) * 40);
    const { changes } = run([...hold(720, 300), ...moving]);
    assert.deepEqual(changes.map((c) => c.position), ['sitting']);
  }],
  ['the first sample in the dead band decides nothing', () => {
    const { changes } = run(hold(900, 600));
    assert.deepEqual(changes, []);
  }],
]));

test("The sit and stand limits come from routine, then adaptive, then personal, then env config, then the 45/45 default, and the result says which source won.", () => runCases([
  ['reminder: default is 45 min sitting and 45 min standing', () => {
    const sitting = { position: 'sitting', since: T0 };
    assert.equal(dueReminder(sitting, null, T0 + 44 * MIN), null);
    assert.deepEqual(dueReminder(sitting, null, T0 + 45 * MIN), {
      action: 'stand',
      limitMinutes: 45,
      minutesInPosition: 45,
      source: 'default',
    });
    const stand = { position: 'standing', since: T0 };
    assert.equal(dueReminder(stand, null, T0 + 44 * MIN), null);
    assert.deepEqual(dueReminder(stand, null, T0 + 45 * MIN), { action: 'sit', limitMinutes: 45, minutesInPosition: 45, source: 'default' });
    // sitSource names the sit limit only
    assert.equal(dueReminder(stand, null, T0 + 45 * MIN, { sitSource: 'adaptive' }).source, 'default');
    assert.equal(dueReminder(stand, null, T0 + 20 * MIN, { defaultStandMin: 20 }).limitMinutes, 20);
    assert.equal(configFromEnv({ HEALTH_DEFAULT_STAND_MIN: '30' }).defaultStandMin, 30);
    assert.equal(dueReminder({ position: null, since: null }, null, T0), null);
  }],
  ['reminder: the active routine sets both limits', () => {
    const routine = { sit_minutes: 30, stand_minutes: 10 };
    assert.equal(dueReminder({ position: 'sitting', since: T0 }, routine, T0 + 29 * MIN), null);
    assert.equal(dueReminder({ position: 'sitting', since: T0 }, routine, T0 + 30 * MIN).source, 'routine');
    const stand = dueReminder({ position: 'standing', since: T0 }, routine, T0 + 11 * MIN);
    assert.deepEqual([stand.action, stand.limitMinutes, stand.minutesInPosition], ['sit', 10, 11]);
  }],
  ['config: env overrides the defaults, bad values fall back', () => {
    assert.deepEqual(configFromEnv({}), { ...DEFAULTS });
    const c = configFromEnv({ HEALTH_THRESHOLD_MM: '950', HEALTH_BUFFER_MM: '20', HEALTH_SETTLE_S: '60', HEALTH_DEFAULT_SIT_MIN: '30' });
    assert.deepEqual([c.thresholdMm, c.bufferMm, c.settleMs, c.defaultSitMin], [950, 20, 60_000, 30]);
    assert.equal(configFromEnv({ HEALTH_THRESHOLD_MM: 'abc', HEALTH_SETTLE_S: '-5' }).thresholdMm, DEFAULTS.thresholdMm);
    assert.equal(configFromEnv({ HEALTH_SETTLE_S: '-5' }).settleMs, DEFAULTS.settleMs);
  }],
  ['sitLimit precedence: routine > adaptive > personal > default', () => {
    const routine = { sit_minutes: 25, stand_minutes: 5 };
    assert.deepEqual(sitLimit({ routine, adaptiveArm: 40, personalMin: 35 }, 45), { minutes: null, source: 'routine' });
    assert.deepEqual(sitLimit({ adaptiveArm: 40, personalMin: 35 }, 45), { minutes: 40, source: 'adaptive' });
    assert.deepEqual(sitLimit({ personalMin: 35 }, 45), { minutes: 35, source: 'personal' });
    assert.deepEqual(sitLimit({}, 45), { minutes: 45, source: 'default' });
  }],
  ['dueReminder reports which source set the sit limit', () => {
    const now = Date.now();
    const period = { position: 'sitting', since: now - 50 * 60_000 };
    assert.equal(dueReminder(period, null, now, { defaultSitMin: 40, sitSource: 'adaptive' }).source, 'adaptive');
    assert.equal(dueReminder(period, null, now, { defaultSitMin: 40 }).source, 'default');
    assert.equal(dueReminder(period, { sit_minutes: 30, stand_minutes: 5 }, now, { sitSource: 'adaptive' }).source, 'routine');
  }],
]));

// ===== monitor (the loop's I/O, with fake helpers) =====

function fakeMonitor(heightOf, { last = null, failRecord = false } = {}) {
  const flags = { failRecord, desks: [{ user_id: 'u1', mac_address: 'cd:fb:1a:53:fb:e6' }] };
  let t = T0;
  const calls = { record: [], getHeight: 0 };
  const monitor = createMonitor(
    {
      listAssignedDesks: async () => flags.desks,
      getHeight: async () => {
        calls.getHeight++;
        return heightOf(t);
      },
      getLast: async () => last,
      record: async (...args) => {
        if (flags.failRecord) throw new Error('db down');
        calls.record.push(args);
      },
    },
    { now: () => t },
  );
  return {
    monitor,
    calls,
    flags,
    async ticks(n) {
      for (let i = 0; i < n; i++) {
        await monitor.tick();
        t += POLL_S * 1000;
      }
    },
  };
}

test("The health snapshot counts minutes from the first row today and reports firstSeenAt, lastMovedAt and the stand target height.", () => runCases([
  ['lastMovedAt is the time of the last poll that saw movement', () => {
    const { tracker } = run([...hold(720, 100), 1100, ...hold(1100, 100)]);
    assert.equal(tracker.snapshot().lastMovedAt, T0 + 100_000);
  }],
  ['minutesBetween: counts from the first row recorded today, not from midnight', () => {
    const rows = [
      { position: 'sitting', recorded_at: new Date(T0 - 60 * MIN).toISOString() },
      { position: 'standing', recorded_at: new Date(T0 + 30 * MIN).toISOString() },
      { position: 'sitting', recorded_at: new Date(T0 + 50 * MIN).toISOString() },
    ];
    assert.deepEqual(minutesBetween(rows, T0, T0 + 90 * MIN), { sittingMinutes: 40, standingMinutes: 20 });
    assert.deepEqual(minutesBetween([], T0, T0 + MIN), { sittingMinutes: 0, standingMinutes: 0 });
  }],
  ['minutesBetween: a desk left low overnight does not show hours of sitting at 09:00', () => {
    const midnight = Date.UTC(2026, 10, 30, 0, 0, 0);
    const nine = midnight + 9 * 60 * MIN;
    const rows = [{ position: 'sitting', recorded_at: new Date(midnight - 3 * 60 * MIN).toISOString() }]; // 21:00 yesterday
    assert.deepEqual(minutesBetween(rows, midnight, nine), { sittingMinutes: 0, standingMinutes: 0 });
    // the backend has watched the desk since 08:50 today: only those minutes count
    assert.deepEqual(minutesBetween(rows, midnight, nine, nine - 10 * MIN), { sittingMinutes: 10, standingMinutes: 0 });
    // watched since yesterday: still nothing before the first row of today
    assert.deepEqual(minutesBetween(rows, midnight, nine, midnight - MIN), { sittingMinutes: 0, standingMinutes: 0 });
  }],
  ['tracker: snapshot has the time of the first sample', () => {
    const { tracker } = run(hold(720, 30));
    assert.equal(tracker.snapshot().firstSeenAt, T0);
  }],
  ['stand target: preset cm to desk mm, clamped, 1100 without a preset', () => {
    assert.equal(standTargetMm(null), 1100);
    assert.equal(standTargetMm({ value: 110 }), 1100);
    assert.equal(standTargetMm({ value: 105 }), 1050);
    assert.equal(standTargetMm({ value: 50 }), 680); // below the desk's range
    assert.equal(standTargetMm({ value: 160 }), 1320);
    assert.equal(standTargetMm({ value: 'x' }), 1100);
  }],
  ['monitor: lastMovedByMac has the time the desk last moved, null if it never did', async () => {
    const still = fakeMonitor(() => 720);
    await still.ticks(5);
    assert.deepEqual([...still.monitor.lastMovedByMac()], [['cd:fb:1a:53:fb:e6', null]]);
    const moving = fakeMonitor((t) => (t < T0 + 30_000 ? 720 : 1100));
    await moving.ticks(6);
    assert.deepEqual([...moving.monitor.lastMovedByMac()], [['cd:fb:1a:53:fb:e6', T0 + 30_000]]);
  }],
]));

test("A tracker seeded from the last stored row continues from it and writes no duplicate.", () => runCases([
  ['a tracker seeded with the last period does not repeat it, and keeps its start', () => {
    const seed = { position: 'sitting', since: T0 - 30 * MIN };
    const { changes, tracker } = run(hold(720, 300), seed);
    assert.deepEqual(changes, []);
    assert.equal(tracker.snapshot().since, seed.since);
  }],
  ['monitor: continues from the last health row without writing it again', async () => {
    const m = fakeMonitor(() => 720, { last: { position: 'sitting', recorded_at: new Date(T0 - 20 * MIN).toISOString() } });
    await m.ticks(40);
    assert.deepEqual(m.calls.record, []);
    assert.equal(m.monitor.snapshot('u1').since, T0 - 20 * MIN);
  }],
]));

test("The monitor writes one row per posture change, retries a failed write with the original start, and logs an unreachable simulator once.", () => runCases([
  ['monitor: writes one row per confirmed change, stamped with the arrival time and the settled height', async () => {
    const m = fakeMonitor(() => 720);
    await m.ticks(40);
    assert.deepEqual(m.calls.record, [['u1', 'sitting', new Date(T0), 720]]); // with the height that settled it
    assert.equal(m.monitor.snapshot('u1').position, 'sitting');
  }],
  ['monitor: an unreachable simulator does not throw and logs once', async () => {
    const errors = [];
    const original = console.error;
    console.error = (m) => errors.push(m);
    try {
      const m = fakeMonitor(() => {
        throw new Error('Simulator unreachable (GET /desks/x/state)');
      });
      await m.ticks(5);
      assert.equal(m.calls.record.length, 0);
      assert.equal(errors.length, 1);
    } finally {
      console.error = original;
    }
  }],
  ['monitor: a failed write is retried with the same change and keeps the real period start', async () => {
    const original = console.error;
    console.error = () => {};
    try {
      const m = fakeMonitor((t) => (t < T0 + 30_000 ? 720 : 1100), { failRecord: true });
      await m.ticks(40); // the desk moves at T0+30s, every write fails
      assert.equal(m.calls.record.length, 0);
      const movedAt = m.monitor.snapshot('u1').lastMovedAt;
      assert.equal(movedAt, T0 + 30_000); // not lost by dropping the tracker
      m.flags.failRecord = false;
      await m.ticks(2);
      // the change found while the database was down arrives with its real start time
      assert.deepEqual(m.calls.record.map((r) => [r[1], r[2].getTime()]), [['standing', T0 + 30_000]]);
      assert.equal(m.monitor.snapshot('u1').firstSeenAt, T0);
    } finally {
      console.error = original;
    }
  }],
]));

test("startLoop runs one poll at a time and stops when asked.", () => runCases([
  ['startLoop: runs ticks one after another and stops', async () => {
    let running = 0;
    let maxRunning = 0;
    let ticks = 0;
    const stop = startLoop(
      {
        tick: async () => {
          ticks++;
          maxRunning = Math.max(maxRunning, ++running);
          await new Promise((r) => setTimeout(r, 15));
          running--;
        },
      },
      5,
    );
    await new Promise((r) => setTimeout(r, 120));
    stop();
    const seen = ticks;
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(seen >= 3, `ran ${seen} ticks`);
    assert.equal(maxRunning, 1);
    assert.equal(ticks, seen);
  }],
]));

test("Forgetting a desk drops its tracker and pending row, even while a poll is running.", () => runCases([
  ['monitor: a desk reassigned to another user, or unassigned, drops the old tracker', async () => {
    const MAC = 'cd:fb:1a:53:fb:e6';
    const m = fakeMonitor((t) => (t < T0 + 30_000 ? 720 : 1100));
    await m.ticks(6);
    assert.equal(m.monitor.lastMovedByMac().get(MAC), T0 + 30_000);
    m.flags.desks = [{ user_id: 'u2', mac_address: MAC }]; // desk now belongs to u2
    await m.ticks(1);
    assert.equal(m.monitor.snapshot('u1'), null);
    assert.equal(m.monitor.lastMovedByMac().get(MAC), null); // u2 has no movement of its own yet: A's is not shown
    m.flags.desks = [];
    await m.ticks(1);
    assert.equal(m.monitor.snapshot('u2'), null);
    assert.equal(m.monitor.lastMovedByMac().size, 0);
  }],
  ['monitor.forget drops the user, including a pending row', async () => {
    const m = fakeMonitor(() => 720, { failRecord: true });
    await m.ticks(40); // settles on sitting, the write fails and stays pending
    assert.ok(m.monitor.snapshot('u1'));
    m.monitor.forget('u1');
    assert.equal(m.monitor.snapshot('u1'), null);
    m.flags.failRecord = false;
    m.flags.desks = [];
    await m.ticks(1);
    assert.equal(m.calls.record.length, 0); // the pending row was not written back
  }],
  ['monitor.forget during a running poll: the pending row is not written', async () => {
    let m;
    let forgetNow = false;
    m = fakeMonitor(() => {
      if (forgetNow) m.monitor.forget('u1'); // the DELETE lands while getHeight is in flight
      return 720;
    }, { failRecord: true });
    await m.ticks(40); // settles on sitting, the write fails and stays pending
    m.flags.failRecord = false;
    forgetNow = true;
    await m.monitor.tick();
    assert.equal(m.calls.record.length, 0);
  }],
]));

test("Being seen away resets the at-desk clock, and a routine still applies.", () => runCases([
  ['breaks: a gap of breakMin or more restarts the clock, a shorter one does not', () => {
    let e = noteSeen(undefined, T0); // first poll: no break assumed
    assert.equal(e.breakEndedAt, null);
    e = noteSeen(e, T0 + 9 * MIN); // 9 min gap with the default 10
    assert.equal(e.breakEndedAt, null);
    e = noteSeen(e, T0 + 19 * MIN); // 10 min gap
    assert.equal(e.breakEndedAt, T0 + 19 * MIN);
    e = noteSeen(e, T0 + 20 * MIN); // short gap keeps the earlier break
    assert.equal(e.breakEndedAt, T0 + 19 * MIN);
    assert.equal(noteSeen({ lastSeenAt: T0, breakEndedAt: null }, T0 + 3 * MIN, 3).breakEndedAt, T0 + 3 * MIN); // HEALTH_BREAK_MIN
    assert.equal(configFromEnv({ HEALTH_BREAK_MIN: '15' }).breakMin, 15);
  }],
  ['breaks: the reminder counts from the later of the position change and the break; a routine still overrides', () => {
    const sitting = { position: 'sitting', since: T0 };
    const breakAt = T0 + 60 * MIN;
    const since = atDeskSince(sitting.since, breakAt);
    assert.equal(since, breakAt);
    assert.equal(atDeskSince(T0, null), T0);
    assert.equal(atDeskSince(T0 + 90 * MIN, breakAt), T0 + 90 * MIN); // position changed after the break
    // sat 60 min by the desk height, but a break just ended: nothing due
    assert.equal(dueReminder({ ...sitting, since }, null, breakAt + MIN), null);
    assert.equal(dueReminder({ ...sitting, since }, null, breakAt + 45 * MIN).minutesInPosition, 45);
    // the routine's limit applies to the at-desk time
    const routine = { sit_minutes: 30, stand_minutes: 10 };
    assert.equal(dueReminder({ ...sitting, since }, routine, breakAt + 29 * MIN), null);
    assert.equal(dueReminder({ ...sitting, since }, routine, breakAt + 30 * MIN).source, 'routine');
  }],
]));
