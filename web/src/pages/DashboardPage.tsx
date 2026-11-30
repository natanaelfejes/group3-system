import { useEffect, useState } from 'react'
import { loadUser } from '../auth.ts'
import { PageHeader } from '../components/PageHeader.tsx'
import { Section } from '../components/Section.tsx'
import { useShareActivity } from '../presence.ts'
import type { HealthStatus, Preset } from '../types.ts'

// Everyone sees this page
// There are no buttons for making presets or routines here, that's done on the Presets & routines page, no need for it here

// We show this dash wherever there's no data yet
const EMPTY = '—'

// How often the health card asks the backend, in ms
const HEALTH_POLL_MS = 5000

// What the health card knows: still loading, a quiet error line, or the answer
type HealthState = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ok'; health: HealthStatus }

// Asks GET /api/health/:userId every few seconds. The user comes from the saved login (auth.ts).
// A 400 (the demo user is not a real uuid) or 503 (no database) is not a crash, just a line of text.
// Answers that arrive late (an older request, or one for a user who is no longer logged in) are ignored,
// and an answer stored for another user is never shown.
function useHealth(): HealthState {
  const userId = loadUser()?.user_id
  const [stored, setStored] = useState<{ userId: string; state: HealthState } | null>(null)

  useEffect(() => {
    if (!userId) return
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
  }, [userId])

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

// Moves the desk to a height (in cm).
// have to send it to the backend
function moveDesk(_heightCm: number) {}

export function DashboardPage() {
  // TODO: load this user's desk, presets, routines and health from the database (the page gets `user` for that).
  // For now these lists are empty, so nothing shows up and the buttons have nothing to do.
  const presets: Preset[] = []
  const health = useHealth()
  const today = health.kind === 'ok' ? health.health.today : null
  const minutes = (n?: number) => (n === undefined ? EMPTY : `${n} min`)

  return (
    <>
      <div className="hidden md:block">
        <PageHeader title="My desk" description="Here is your desk and today's activity.">
          {/* Will show the desk name and whether it's connected */}
          <span className="badge">{EMPTY}</span>
        </PageHeader>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="order-3 grid grid-cols-2 gap-4 md:order-none md:col-span-2 md:grid-cols-4">
          <StatTile label="Assigned desk" className="hidden md:block" />
          <StatTile label="At sitting height today" value={minutes(today?.sittingMinutes)} />
          <StatTile label="At standing height today" value={minutes(today?.standingMinutes)} />
          <StatTile label="Next routine" className="hidden md:block" />
        </div>

        <Section title="Desk control" className="order-1 md:order-none">
          <div className="flex flex-col gap-4 md:flex-row md:justify-between">
            <div className="text-center md:text-left">
              <p className="text-xs text-neutral-600">Current height</p>
              <p className="my-1 text-5xl font-bold">{EMPTY}</p>
              <p className="hidden text-sm text-neutral-600 md:block">Range {EMPTY}</p>
            </div>
            {/* On a phone Down is on the left and Up on the right, on a computer Up is above Down */}
            <div className="flex flex-row-reverse gap-2 md:w-32 md:flex-col">
              <button type="button" className="btn flex-1 md:flex-none">▲ Up</button>
              <button type="button" className="btn flex-1 md:flex-none">▼ Down</button>
            </div>
          </div>
          <p className="mt-4 text-xs text-neutral-600">Hold to move, release to stop</p>

          <h3 className="mt-4 mb-2 text-sm font-medium">My presets</h3>
          {presets.length === 0 ? (
            <p className="text-sm text-neutral-500">No presets yet. Add them on the Presets & routines page.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {presets.map((preset) => (
                <button key={preset.preset_id} type="button" className="btn" onClick={() => moveDesk(preset.value)}>
                  {preset.position_name} · {preset.value} cm
                </button>
              ))}
            </div>
          )}
        </Section>

        <Section title="My health" className="order-2 md:order-none">
          <div className="hidden md:block">
            {/* The chart of sitting vs standing this week goes here */}
            <div className="h-40" />
            <div className="mt-2 mb-4 flex gap-4 text-xs text-neutral-600">
              <span className="flex items-center gap-1.5">
                <span className="size-2.5 bg-neutral-800" /> Standing
              </span>
              <span className="flex items-center gap-1.5">
                <span className="size-2.5 bg-neutral-200" /> Sitting
              </span>
            </div>
          </div>
          <HealthCard state={health} />
        </Section>

        <Section title="My routines" className="hidden md:col-span-2 md:block">
          {/* The user's routines will be listed here, one per row */}
          <p className="text-sm text-neutral-500">No routines yet.</p>
        </Section>
      </div>
    </>
  )
}

// The desk's activity and, only when one is due, the reminder. We only know the desk height and when it last
// moved, so the text never says that the person is sitting or at the desk.
function HealthCard({ state }: { state: HealthState }) {
  const [busy, setBusy] = useState(false)
  const [moveError, setMoveError] = useState<string | null>(null)
  const sharing = useShareActivity(loadUser()?.user_id)

  if (state.kind === 'loading') return <p className="text-sm text-neutral-500">Loading…</p>
  if (state.kind === 'error') return <p className="text-sm text-neutral-500">{state.message}</p>
  const { health } = state

  async function standNow() {
    if (!health.deskId) return
    setBusy(true)
    setMoveError(null)
    try {
      await moveDeskMm(health.deskId, health.standHeightMm)
    } catch (err) {
      setMoveError(err instanceof Error ? err.message : 'The desk did not move.')
    } finally {
      setBusy(false)
    }
  }

  const reminder = health.reminder
  return (
    <div className="flex flex-col gap-3">
      <div className="text-sm">
        <p>
          {health.position
            ? `Desk at ${health.position} height for ${health.minutesInPosition} min`
            : 'No desk height data yet'}
        </p>
        <p className="text-neutral-600">
          {health.lastMovedMinutesAgo === null ? 'Last moved: no data' : `Last moved ${health.lastMovedMinutesAgo} min ago`}
        </p>
      </div>
      {reminder && (
        <div className="rounded-lg bg-neutral-100 p-4">
          <p className="text-sm font-medium">
            The desk has been at {health.position} height for {reminder.minutesInPosition} min
          </p>
          <p className="text-sm text-neutral-600">The limit is {reminder.limitMinutes} min.</p>
        </div>
      )}
      {sharing && <p className="text-xs text-neutral-600">Your admin can see whether you are active.</p>}
      {/* Always there: standing up on demand does not need a reminder */}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={reminder?.action === 'stand' ? 'btn-primary' : 'btn'}
          disabled={busy || !health.deskId}
          title={health.deskId ? undefined : 'No desk is assigned to you'}
          onClick={standNow}
        >
          Stand now
        </button>
        {moveError && <p className="text-sm text-neutral-600">{moveError}</p>}
      </div>
    </div>
  )
}

function StatTile({ label, value, className = '' }: { label: string; value?: string; className?: string }) {
  return (
    <div className={`card p-4 ${className}`}>
      <p className="text-xs text-neutral-600">{label}</p>
      <p className="mt-1 text-xl font-semibold">{value ?? EMPTY}</p>
    </div>
  )
}
