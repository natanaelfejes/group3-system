import { useEffect, useRef, useState } from 'react'
import { loadUser } from '../auth.ts'
import { PageHeader } from '../components/PageHeader.tsx'
import { Section } from '../components/Section.tsx'
import { DESK_NOTICE, saveShareActivity, useAway, useShareActivity } from '../presence.ts'
import {
  askNotifications,
  beep,
  canAskNotifications,
  notifyReminder,
  primeAudio,
  reminderAppeared,
  setSoundEnabled,
  setTitleAlert,
  soundEnabled,
} from '../reminderAlert.ts'
import type { HealthStatus, Heights } from '../types.ts'
import { useStats } from '../stats.ts'

// Everyone sees this page

// Shown wherever there's no data yet
const EMPTY = '—'

// How often the health card asks the backend, in ms
const HEALTH_POLL_MS = 5000

// What the health card knows: still loading, a quiet error line, or the answer
type HealthState = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ok'; health: HealthStatus }

// Asks GET /api/health/:userId every few seconds. The user comes from the saved login (auth.ts).
// A 400 (the demo user is not a real uuid) or 503 (no database) is not a crash, just a line of text.
// Answers that arrive late (an older request, or one for a user who is no longer logged in) are ignored,
// and an answer stored for another user is never shown.
function useHealth(paused: boolean): HealthState {
  const userId = loadUser()?.user_id
  const [stored, setStored] = useState<{ userId: string; state: HealthState } | null>(null)

  useEffect(() => {
    if (!userId || paused) return // paused: the server sees the gap and starts a break
    const controller = new AbortController()
    let latest = 0
    async function load() {
      const mine = ++latest
      const show = (state: HealthState) => {
        if (mine === latest && !controller.signal.aborted) setStored({ userId: userId!, state })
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
        show({ kind: 'error', message })
      } catch {
        show({ kind: 'error', message: 'Health data could not be loaded.' })
      }
    }
    load()
    const timer = setInterval(load, HEALTH_POLL_MS)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [userId, paused])

  if (!userId) return { kind: 'error', message: 'Log in to see health data.' }
  return stored?.userId === userId ? stored.state : { kind: 'loading' }
}

// "Stand now": moves the desk to the height the backend suggests (the standing preset, else 1100 mm).
// PUT /api/desks/:deskId/position with { position_mm } answers with the height the desk accepted.
async function moveDeskMm(deskId: string, positionMm: number) {
  const res = await fetch(`/api/desks/${deskId}/position`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ position_mm: positionMm }),
  })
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

const cm = (mm: number) => `${(mm / 10).toFixed(1)} cm`

// The simulator's limits (backend deskSimulatorClient.js); the API does not expose them per desk
const MIN_MM = 680
const MAX_MM = 1320
const STEP_MM = 50
const DESK_POLL_MS = 3000
const MOVING_POLL_MS = 500 // while a move is in progress
const MOVE_GIVE_UP_MS = 10000 // stop waiting for the desk to arrive

type DeskInfo = { name: string; mm: number }

// The assigned desk's name and live height, polled like the health card. null until the first answer.
function useDesk(deskId: string, refreshKey: number, pollMs: number): DeskInfo | 'offline' | null {
  const [stored, setStored] = useState<{ deskId: string; info: DeskInfo | 'offline' } | null>(null)
  useEffect(() => {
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
        setStored({ deskId, info: { name: desk.config.name, mm: desk.state.position_mm } })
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
  }, [deskId, refreshKey, pollMs])
  return stored?.deskId === deskId ? stored.info : null
}

function DeskControl({ deskId }: { deskId: string }) {
  const [moves, setMoves] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [target, setTarget] = useState<number | null>(null) // where the desk was last told to go
  const found = useDesk(deskId, moves, target === null ? DESK_POLL_MS : MOVING_POLL_MS)
  const desk = found === 'offline' ? null : found
  const shownMm = target ?? desk?.mm ?? 0

  // Forget the target once the desk is there, or after a while if it never gets there
  useEffect(() => {
    if (target === null) return
    if (desk && Math.abs(desk.mm - target) <= 2) {
      setTarget(null)
      return
    }
    const timer = setTimeout(() => setTarget(null), MOVE_GIVE_UP_MS)
    return () => clearTimeout(timer)
  }, [target, desk])

  async function step(deltaMm: number) {
    if (!desk) return
    setBusy(true)
    setError(null)
    try {
      const next = Math.min(MAX_MM, Math.max(MIN_MM, shownMm + deltaMm))
      await moveDeskMm(deskId, next)
      setTarget(next)
      setMoves((n) => n + 1)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The desk did not move.')
    } finally {
      setBusy(false)
    }
  }

  if (found === 'offline') return <p className="text-sm text-neutral-600">Your desk is offline.</p>
  if (!desk) return <div className="h-24 animate-pulse rounded-lg bg-neutral-50" aria-busy="true" />
  return (
    <div className="flex flex-col gap-4 md:flex-row md:justify-between">
      <div className="text-center md:text-left">
        <p className="text-xs text-neutral-600">{desk.name}</p>
        <p className="my-1 text-5xl font-bold tabular-nums">{(desk.mm / 10).toFixed(1)} cm</p>
        {target !== null && <p className="text-sm text-neutral-600">Moving to {cm(target)}…</p>}
        {error && <p className="text-sm text-neutral-600">{error}</p>}
      </div>
      {/* On a phone Down is on the left and Up on the right, on a computer Up is above Down */}
      <div className="flex flex-row-reverse gap-2 md:w-32 md:flex-col">
        <button type="button" className="btn flex-1 md:flex-none" disabled={busy || shownMm >= MAX_MM} onClick={() => step(STEP_MM)}>
          ▲ Up
        </button>
        <button type="button" className="btn flex-1 md:flex-none" disabled={busy || shownMm <= MIN_MM} onClick={() => step(-STEP_MM)}>
          ▼ Down
        </button>
      </div>
    </div>
  )
}

// Shown once, on first run: time is counted only at the desk, with the off switch right next to it.
const NOTICE_KEY = 'heighthub.deskNoticeSeen'
function DeskNotice() {
  const userId = loadUser()?.user_id
  const [seen, setSeen] = useState(() => {
    try {
      return localStorage.getItem(NOTICE_KEY) === '1'
    } catch {
      return true
    }
  })
  if (seen || !userId) return null
  const close = () => {
    try {
      localStorage.setItem(NOTICE_KEY, '1')
    } catch {
      // shown again next visit
    }
    setSeen(true)
  }
  return (
    <div role="note" className="flex flex-wrap items-center gap-3 rounded-lg border border-neutral-200 p-3 text-sm">
      <span className="flex-1">{DESK_NOTICE}</span>
      <button type="button" className="btn" onClick={close}>OK</button>
      <button
        type="button"
        className="btn"
        onClick={() => {
          saveShareActivity(userId, false)
          close()
        }}
      >
        Turn off
      </button>
    </div>
  )
}

export function DashboardPage() {
  const away = useAway()
  const health = useHealth(away)
  const today = health.kind === 'ok' ? health.health.today : null
  // Keep the last known desk for this user, so one failed poll does not hide the control
  const userId = loadUser()?.user_id
  const [lastDesk, setLastDesk] = useState<{ userId?: string; deskId: string } | null>(null)
  const freshDesk = health.kind === 'ok' ? health.health.deskId : null
  if (freshDesk && (lastDesk?.userId !== userId || lastDesk?.deskId !== freshDesk)) setLastDesk({ userId, deskId: freshDesk })
  const deskId = freshDesk ?? (lastDesk?.userId === userId ? lastDesk?.deskId : null) ?? null
  const minutes = (n?: number) => (n === undefined ? EMPTY : `${n} min`)

  return (
    <>
      <div className="hidden md:block">
        <PageHeader title="My desk" description="Here is your desk and today's activity." />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="order-3 grid grid-cols-2 gap-4 md:order-none md:col-span-2">
          <StatTile label="At sitting height today" value={minutes(today?.sittingMinutes)} />
          <StatTile label="At standing height today" value={minutes(today?.standingMinutes)} />
        </div>

        <Section title="Desk control" className="order-1 md:order-none">
          {deskId ? (
            <DeskControl deskId={deskId} />
          ) : (
            <p className="text-sm text-neutral-600">
              {health.kind === 'loading' ? 'Loading...' : health.kind === 'error' ? health.message : 'No desk assigned yet'}
            </p>
          )}
        </Section>

        <Section title="My health" className="order-2 md:order-none">
          <HealthCard state={health} away={away} />
        </Section>
      </div>
    </>
  )
}

// The desk's activity and, only when one is due, the reminder. We only know the desk height and when it last
// moved, so the text never says that the person is sitting or at the desk.
function HealthCard({ state, away }: { state: HealthState; away: boolean }) {
  const [busy, setBusy] = useState(false)
  const [moveError, setMoveError] = useState<string | null>(null)
  const userId = loadUser()?.user_id
  const sharing = useShareActivity(userId)
  const stats = useStats(userId, 7)
  // previousMm changes after each move, so reload the heights when the desk position changes
  const heights = useHeights(userId, state.kind === 'ok' ? state.health.position : null)

  const [sound, setSound] = useState(soundEnabled)
  const [canAsk, setCanAsk] = useState(canAskNotifications)
  const prevAction = useRef<'stand' | 'sit' | null>(null)
  useEffect(() => {
    if (state.kind !== 'ok' || away) return // no alerts while the screen is locked or idle; a failed or loading poll must not reset the transition check
    const reminder = state.health.reminder
    const action = reminder?.action ?? null
    // A page load with a reminder already active alerts once on purpose: a returning user should be told.
    if (reminder && reminderAppeared(prevAction.current, action)) {
      notifyReminder(reminder.action, reminder.minutesInPosition)
      if (soundEnabled()) beep()
    }
    setTitleAlert(action)
    prevAction.current = action
  }, [state, away])
  useEffect(() => () => setTitleAlert(null), [])

  if (state.kind === 'loading')
    return <div className="h-32 animate-pulse rounded-lg bg-neutral-50" aria-busy="true" />
  if (state.kind === 'error') return <p className="mt-2 text-sm text-neutral-600">{state.message}</p>
  const { health } = state

  async function move(mm: number) {
    if (!health.deskId) return
    setBusy(true)
    setMoveError(null)
    try {
      await moveDeskMm(health.deskId, mm)
    } catch (err) {
      setMoveError(err instanceof Error ? err.message : 'The desk did not move.')
    } finally {
      setBusy(false)
    }
  }

  const reminder = health.reminder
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
      disabled={busy || !health.deskId}
      title={health.deskId ? undefined : 'No desk is assigned to you'}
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
          {standDue && standNow(true)}
        </div>
      )}
      <div className="text-sm tabular-nums">
        <p>
          {health.position
            ? `Desk at ${health.position} height for ${health.minutesInPosition} min`
            : 'No desk height data yet'}
        </p>
        {!reminder && health.position === 'sitting' && health.limitMinutes != null && health.atDeskMinutes != null && (
          <p>Stand up in {Math.max(0, health.limitMinutes - health.atDeskMinutes)} min</p>
        )}
        <p className="text-neutral-600">
          {health.lastMovedMinutesAgo === null ? 'Not moved yet today' : `Last moved ${health.lastMovedMinutesAgo} min ago`}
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
              disabled={busy}
              onClick={() => move(mm)}
              className="px-2 py-2 text-center hover:bg-neutral-50 disabled:opacity-50"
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
      <DeskNotice />
      {/* Always there: standing up on demand does not need a reminder */}
      {(!standDue || moveError) && (
        <div className="flex flex-wrap items-center gap-3">
          {!standDue && standNow(false)}
          {moveError && <p className="text-sm text-neutral-600">{moveError}</p>}
        </div>
      )}
    </div>
  )
}

function StatTile({ label, value, className = '' }: { label: string; value?: string; className?: string }) {
  return (
    <div className={`card p-4 ${className}`}>
      <p className="text-xs text-neutral-600">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums">{value ?? EMPTY}</p>
    </div>
  )
}
