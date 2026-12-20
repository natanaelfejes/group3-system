import { useEffect, useRef, useState } from 'react'
import { ago } from '../format.ts'
import { loadUser } from '../auth.ts'
import { PageHeader } from '../components/PageHeader.tsx'
import { Section } from '../components/Section.tsx'
import { StatusTile } from '../components/StatusTile.tsx'
import { useAway, useShareActivity } from '../presence.ts'
import {
  askNotifications,
  beep,
  canAskNotifications,
  isSnoozed,
  loadSnooze,
  notifyReminder,
  primeAudio,
  reminderAppeared,
  saveSnooze,
  setSoundEnabled,
  setTitleAlert,
  SNOOZE_MIN,
  soundEnabled,
  type Snooze,
} from '../reminderAlert.ts'
import type { HealthStatus, Heights } from '../types.ts'
import { useStats } from '../stats.ts'

const EMPTY = '—'

const HEALTH_POLL_MS = 5000

type HealthState = { kind: 'loading' } | { kind: 'error'; message: string; isError: boolean } | { kind: 'ok'; health: HealthStatus }

// Asks GET /api/health/:userId every few seconds. The user comes from the saved login (auth.ts).
// A 400 (the demo user is not a real uuid) or 503 (no database) is not a crash, just a line of text.
// Answers that arrive late (an older request, or one for a user who is no longer logged in) are ignored,
// and an answer stored for another user is never shown.
function useHealth(paused: boolean): [HealthState, string | null] {
  const userId = loadUser()?.user_id
  const [stored, setStored] = useState<{ userId: string; state: HealthState; lastDesk: string | null } | null>(null)

  useEffect(() => {
    if (!userId || paused) return // paused: the server sees the gap and starts a break
    const controller = new AbortController()
    let latest = 0
    async function load() {
      const mine = ++latest
      const show = (state: HealthState) => {
        if (mine === latest && !controller.signal.aborted) setStored((prev) => ({
            userId: userId!,
            state,
            // keep the last known desk for this user, so one failed poll does not hide the control
            lastDesk: (state.kind === 'ok' && state.health.deskId) || (prev && prev.userId === userId ? prev.lastDesk : null),
          }))
      }
      try {
        const res = await fetch(`/api/health/${encodeURIComponent(userId!)}`, { signal: controller.signal })
        if (res.ok) return show({ kind: 'ok', health: await res.json() })
        const message =
          res.status === 400
            ? 'No health data for this account yet (it needs a real user).'
            : res.status === 503
              ? 'Health data is not available right now.'
              : 'Health data could not be loaded.'
        show({ kind: 'error', message, isError: res.status !== 400 && res.status !== 503 })
      } catch {
        show({ kind: 'error', message: 'Health data could not be loaded.', isError: true })
      }
    }
    load()
    const timer = setInterval(load, HEALTH_POLL_MS)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [userId, paused])

  if (!userId) return [{ kind: 'error', message: 'Log in to see health data.', isError: false }, null]
  return stored?.userId === userId ? [stored.state, stored.lastDesk] : [{ kind: 'loading' }, null]
}

const OFF_TEXT = 'Desk is switched off by maintenance.'

// "Stand now": moves the desk to the height the backend suggests (the standing preset, else 1100 mm).
// PUT /api/desks/:deskId/position with { position_mm } answers with the height the desk accepted.
async function moveDeskMm(deskId: string, positionMm: number) {
  const res = await fetch(`/api/desks/${encodeURIComponent(deskId)}/position`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ position_mm: positionMm }),
  })
  if (res.status === 409) throw new Error(OFF_TEXT)
  if (!res.ok) throw new Error(`The desk did not move (${res.status}).`)
}

// The user's usual sit and stand heights (backend: most common height per position over 30 days)
// A failed reload keeps the last chips (for the same person); another person never sees them.
function useHeights(userId: string | undefined, refreshKey: unknown): Heights | null {
  const [stored, setStored] = useState<{ userId: string; heights: Heights } | null>(null)
  useEffect(() => {
    if (!userId) return
    const controller = new AbortController()
    fetch(`/api/heights/${encodeURIComponent(userId)}`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((heights) => heights && setStored({ userId, heights }))
      .catch(() => {}) // no chips is fine
    return () => controller.abort()
  }, [userId, refreshKey])
  return stored && stored.userId === userId ? stored.heights : null
}

// Eases a shown number towards its latest value (~300 ms). No count-up on mount; an unchanged value starts no tween.
function useTween(value: number, ms = 300) {
  const [shown, setShown] = useState(value)
  const from = useRef(value)
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  useEffect(() => {
    const start = from.current
    if (start === value || reduced) return
    const t0 = performance.now()
    let raf = requestAnimationFrame(function tick(now) {
      const k = Math.min(1, (now - t0) / ms)
      from.current = start + (value - start) * (1 - (1 - k) ** 3) // ease-out
      setShown(from.current)
      if (k < 1) raf = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(raf)
  }, [value, ms, reduced])
  return reduced ? value : shown
}

function AnimatedCm({ mm }: { mm: number }) {
  return <>{(useTween(mm) / 10).toFixed(1)} cm</>
}

const cm = (mm: number) => `${(mm / 10).toFixed(1)} cm`

// The simulator's limits (backend deskSimulatorClient.js); the API does not expose them per desk
const MIN_MM = 680
const MAX_MM = 1320
const STEP_MM = 50
const DESK_POLL_MS = 3000
const ARRIVED_MM = 10 // within 1 cm counts as there
const MOVING_POLL_MS = 500 // while a move is in progress
const MOVE_GIVE_UP_MS = 30000 // stop waiting for the desk to arrive

type DeskInfo = { name: string; mm: number; poweredOff: boolean }

// The assigned desk's name and live height, polled like the health card. null until the first answer.
function useDesk(deskId: string, refreshKey: number, pollMs: number, setTarget: (fn: (t: number | null) => number | null) => void): DeskInfo | 'offline' | null {
  const [stored, setStored] = useState<{ deskId: string; info: DeskInfo | 'offline' } | null>(null)
  useEffect(() => {
    if (!deskId) return
    const controller = new AbortController()
    let latest = 0
    async function load() {
      const mine = ++latest
      try {
        const res = await fetch(`/api/desks/${encodeURIComponent(deskId)}`, { signal: controller.signal })
        if (!res.ok) {
          if (mine === latest && !controller.signal.aborted) setStored({ deskId, info: 'offline' })
          return
        }
        const desk = await res.json()
        if (mine !== latest || controller.signal.aborted) return // a newer poll was started
        setStored({ deskId, info: { name: desk.config.name, mm: desk.state.position_mm, poweredOff: desk.poweredOff === true } })
        // Forget the target as soon as the desk arrives
        setTarget((t) => (t !== null && Math.abs(desk.state.position_mm - t) <= ARRIVED_MM ? null : t))
      } catch {
        // keep the last reading
      }
    }
    load()
    const timer = setInterval(load, pollMs)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [deskId, refreshKey, pollMs, setTarget])
  return stored?.deskId === deskId ? stored.info : null
}

// One desk poller for the page (in DashboardPage), shared by DeskControl and HealthCard
type DeskShared = {
  found: DeskInfo | 'offline' | null
  target: number | null // where the desk was last told to go, null once it is there or after 30 s
  moved: (mm: number) => void
  failed: () => void
}

function DeskControl({ deskId, shared }: { deskId: string; shared: DeskShared }) {
  const { found, target } = shared
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const desk = found === 'offline' ? null : found
  const shownMm = target ?? desk?.mm ?? 0

  async function step(deltaMm: number) {
    if (!desk) return
    setBusy(true)
    setError(null)
    try {
      const next = Math.min(MAX_MM, Math.max(MIN_MM, shownMm + deltaMm))
      await moveDeskMm(deskId, next)
      shared.moved(next)
    } catch (err) {
      shared.failed()
      setError(err instanceof Error ? err.message : 'The desk did not move.')
    } finally {
      setBusy(false)
    }
  }

  if (found === 'offline') return <p className="text-sm text-neutral-600"><span className="status status-off mr-1.5">Off</span>Your desk is offline.</p>
  if (!desk) return <div className="h-24 animate-pulse rounded-lg bg-neutral-50" aria-busy="true" />
  return (
    <div className="flex flex-col gap-4 md:flex-row md:justify-between">
      <div className="text-center md:text-left">
        <p className="text-xs text-neutral-600">{desk.name}</p>
        <p className="my-1 text-5xl font-bold tabular-nums"><AnimatedCm mm={desk.mm} /></p>
        {target !== null && !error && <p className="text-sm text-neutral-600">Moving to {cm(target)}…</p>}
        {error && <p className="text-sm text-danger">{error}</p>}
      </div>
      {/* On a phone Down is on the left and Up on the right, on a computer Up is above Down */}
      <div className="flex flex-row-reverse gap-2 md:w-32 md:flex-col">
        <button type="button" className="btn flex-1 md:flex-none" disabled={busy || desk.poweredOff || shownMm >= MAX_MM} onClick={() => step(STEP_MM)}>
          ▲ Up
        </button>
        <button type="button" className="btn flex-1 md:flex-none" disabled={busy || desk.poweredOff || shownMm <= MIN_MM} onClick={() => step(-STEP_MM)}>
          ▼ Down
        </button>
      </div>
    </div>
  )
}

export function DashboardPage() {
  const away = useAway()
  const [health, deskId] = useHealth(away)
  const today = health.kind === 'ok' ? health.health.today : null
  const minutes = (n?: number) => (n === undefined ? EMPTY : `${n} min`)
  const [moves, setMoves] = useState(0)
  const [target, setTarget] = useState<number | null>(null)
  const found = useDesk(deskId ?? '', moves, target === null ? DESK_POLL_MS : MOVING_POLL_MS, setTarget)
  const shared: DeskShared = { found, target, moved: (mm) => (setTarget(mm), setMoves((n) => n + 1)), failed: () => setTarget(null) }
  // Forget the target after 30 s if the desk never gets there (depends on the target only, so polls do not reset it)
  useEffect(() => {
    if (target === null) return
    const timer = setTimeout(() => setTarget(null), MOVE_GIVE_UP_MS)
    return () => clearTimeout(timer)
  }, [target])

  return (
    <>
      <div className="hidden md:block">
        <PageHeader title="My desk" description="Desk height and today's activity." />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="[--d:120ms] order-3 grid grid-cols-2 gap-4 md:order-none md:col-span-2">
          <StatusTile label="At sitting height today" value={minutes(today?.sittingMinutes)} />
          <StatusTile label="At standing height today" value={minutes(today?.standingMinutes)} />
        </div>

        <Section title="Desk control" className="order-1 md:order-none">
          {deskId ? (
            <DeskControl deskId={deskId} shared={shared} />
          ) : (
            <p className={`text-sm ${health.kind === 'error' && health.isError ? 'text-danger' : 'text-neutral-600'}`}>
              {health.kind === 'loading' ? 'Loading...' : health.kind === 'error' ? health.message : 'No desk assigned yet'}
            </p>
          )}
        </Section>

        <Section title="My health" className="[--d:60ms] order-2 md:order-none">
          <HealthCard state={health} shared={shared} away={away} />
        </Section>
      </div>
    </>
  )
}

// The desk's activity and, only when one is due, the reminder. We only know the desk height and when it last
// moved, so the text never says that the person is sitting or at the desk.
function HealthCard({ state, shared, away }: { state: HealthState; shared: DeskShared; away: boolean }) {
  const [busy, setBusy] = useState(false)
  const [moveError, setMoveError] = useState<string | null>(null)
  const userId = loadUser()?.user_id
  const sharing = useShareActivity(userId)
  const stats = useStats(userId, 7)
  // previousMm changes after each move, so reload the heights when the desk position changes
  const heights = useHeights(userId, state.kind === 'ok' ? state.health.position : null)
  const { found } = shared
  const poweredOff = found !== null && found !== 'offline' && found.poweredOff

  const [sound, setSound] = useState(soundEnabled)
  const [canAsk, setCanAsk] = useState(canAskNotifications)
  const [snooze, setSnooze] = useState(() => loadSnooze(userId))
  function changeSnooze(next: Snooze | null) {
    saveSnooze(userId, next)
    setSnooze(next)
  }
  const prevAction = useRef<'stand' | 'sit' | null>(null)
  useEffect(() => {
    if (state.kind !== 'ok' || away) return // no alerts while the screen is locked or idle; a failed or loading poll must not reset the transition check
    const reminder = state.health.reminder
    const due = reminder?.action ?? null
    // The snooze ends early when the reminder goes away (the person moved) or turns into the other action
    if (snooze && (snooze.action !== due || Date.now() >= snooze.until)) {
      saveSnooze(userId, null)
      setSnooze(null)
    }
    // A snoozed reminder counts as not shown, so it alerts again when the snooze is over
    const action = isSnoozed(snooze, due, Date.now()) ? null : due
    // A page load with a reminder already active alerts once on purpose: a returning user should be told.
    if (reminder && action && reminderAppeared(prevAction.current, action)) {
      notifyReminder(reminder.action, reminder.minutesInPosition)
      if (soundEnabled()) beep()
    }
    setTitleAlert(action)
    prevAction.current = action
  }, [state, away, snooze, userId])
  useEffect(() => () => setTitleAlert(null), [])

  if (state.kind === 'loading')
    return <div className="h-32 animate-pulse rounded-lg bg-neutral-50" aria-busy="true" />
  if (state.kind === 'error') return <p className={`mt-2 text-sm ${state.isError ? 'text-danger' : 'text-neutral-600'}`}>{state.message}</p>
  const { health } = state

  async function move(mm: number) {
    if (!health.deskId) return
    setBusy(true)
    setMoveError(null)
    try {
      await moveDeskMm(health.deskId, mm)
      shared.moved(mm)
    } catch (err) {
      shared.failed()
      setMoveError(err instanceof Error ? err.message : 'The desk did not move.')
    } finally {
      setBusy(false)
    }
  }

  const due = health.reminder
  const reminder = due && !isSnoozed(snooze, due.action, Date.now()) ? due : null
  // Hidden when a value is null
  const chips: [string, number][] = []
  if (heights?.sit) chips.push(['Sit', heights.sit.mm])
  if (heights?.stand) chips.push(['Stand', heights.stand.mm])
  if (heights?.previousMm != null) chips.push(['Back to', heights.previousMm])
  // The reminder banner carries the button when a stand-up is due, otherwise it sits in the row below
  const standNow = (primary: boolean) => (
    <button
      type="button"
      className={primary ? 'btn-primary' : 'btn'}
      disabled={busy || !health.deskId || poweredOff}
      title={poweredOff ? OFF_TEXT : health.deskId ? undefined : 'No desk is assigned to you'}
      onClick={() => move(health.standHeightMm)}
    >
      Stand now
    </button>
  )
  const standDue = reminder?.action === 'stand'
  return (
    <div className="mt-2 flex flex-col gap-4" onClick={primeAudio}>
      {reminder && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-600/40 bg-blue-600/10 p-4"
        >
          <div className="text-sm">
            <p className="font-semibold">Time to {reminder.action === 'stand' ? 'stand up' : 'sit down'}</p>
            <p className="text-neutral-600 tabular-nums">
              The desk has been at {health.position} height for {reminder.minutesInPosition} min. The limit is{' '}
              {reminder.limitMinutes} min{reminder.source === 'adaptive' ? ', adapted to you' : ''}.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {standDue && standNow(true)}
            <button
              type="button"
              className="btn"
              onClick={() => changeSnooze({ action: reminder.action, until: Date.now() + SNOOZE_MIN * 60_000 })}
            >
              Not now
            </button>
          </div>
        </div>
      )}
      {!reminder && due && snooze && (
        <p className="text-sm text-neutral-600">
          Reminder snoozed. It comes back in {Math.max(1, Math.ceil((snooze.until - Date.now()) / 60_000))} min.{' '}
          <button type="button" className="underline" onClick={() => changeSnooze(null)}>
            Show it now
          </button>
        </p>
      )}
      <div className="text-sm tabular-nums">
        <p>
          {health.position
            ? `Desk at ${health.position} height for ${health.minutesInPosition} min`
            : 'No desk height data yet'}
        </p>
        {!due && health.position === 'sitting' && health.limitMinutes != null && health.atDeskMinutes != null && (
          <p>Stand up in {Math.max(0, health.limitMinutes - health.atDeskMinutes)} min</p>
        )}
        <p className="text-neutral-600">
          {health.lastMovedMinutesAgo === null ? 'Not moved yet today' : `Last moved ${ago(health.lastMovedMinutesAgo)}`}
        </p>
      </div>
      {health.deskId && chips.length > 0 && (
        <div
          className="grid divide-x divide-neutral-200 overflow-hidden rounded-lg border border-neutral-300"
          style={{ gridTemplateColumns: `repeat(${chips.length}, minmax(0, 1fr))` }}
        >
          {chips.map(([label, mm]) => (
            <button
              key={label}
              type="button"
              disabled={busy || poweredOff}
              title={poweredOff ? OFF_TEXT : undefined}
              onClick={() => move(mm)}
              className="px-2 py-2 text-center transition duration-150 ease-soft hover:bg-neutral-50 active:not-disabled:scale-[.97] disabled:opacity-50"
            >
              <span className="block text-xs text-neutral-600">{label}</span>
              <span className="block text-sm font-medium tabular-nums">{cm(mm)}</span>
            </button>
          ))}
        </div>
      )}
      {stats.kind === 'ok' && (
        <p className="text-xs text-neutral-600 tabular-nums">Today's goal {stats.stats.recommendation.goalMin} min standing</p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {canAsk && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              primeAudio()
              askNotifications()
              setCanAsk(false)
            }}
          >
            Turn on alerts
          </button>
        )}
        <button
          type="button"
          className="btn"
          aria-pressed={sound}
          onClick={() => {
            primeAudio()
            setSoundEnabled(!sound)
            setSound(!sound)
          }}
        >
          Sound {sound ? 'on' : 'off'}
        </button>
      </div>
      {sharing && <p className="text-xs text-neutral-600">Your admin can see whether you are active.</p>}
      {/* Always there: standing up on demand does not need a reminder */}
      {(!standDue || moveError || poweredOff) && (
        <div className="flex flex-wrap items-center gap-3">
          {!standDue && standNow(false)}
          {poweredOff && <p className="text-sm text-neutral-600">{OFF_TEXT}</p>}
          {moveError && <p className="text-sm text-danger">{moveError}</p>}
        </div>
      )}
    </div>
  )
}
