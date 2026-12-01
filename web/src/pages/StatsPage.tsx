import { useState } from 'react'
import { loadUser } from '../auth.ts'
import { PageHeader } from '../components/PageHeader.tsx'
import { Section } from '../components/Section.tsx'
import { StatusTile } from '../components/StatusTile.tsx'
import { useStats } from '../stats.ts'
import type { Stats } from '../types.ts'

const hhmm = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`)

export function StatsPage() {
  const userId = loadUser()?.user_id
  const [days, setDays] = useState<7 | 28>(7)
  const state = useStats(userId, days)

  return (
    <>
      <PageHeader title="Stats" description="How much you sat and stood at your desk.">
        <div className="inline-flex rounded-lg border border-neutral-300 p-1">
          {([7, 28] as const).map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => setDays(d)}
              className={`rounded-md px-3 py-1 text-sm ${
                days === d ? 'bg-neutral-900 text-white' : 'text-neutral-600 hover:bg-neutral-100'
              }`}
            >
              {d} days
            </button>
          ))}
        </div>
      </PageHeader>

      {state.kind === 'loading' ? (
        <p className="text-sm text-neutral-500">Loading…</p>
      ) : state.kind === 'error' ? (
        <p className="text-sm text-neutral-500">{state.message}</p>
      ) : state.stats.days.length === 0 ? (
        <p className="text-sm text-neutral-500">No data yet.</p>
      ) : (
        <StatsBody stats={state.stats} />
      )}
    </>
  )
}

function StatsBody({ stats }: { stats: Stats }) {
  const today = stats.days[stats.days.length - 1]
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Section title="Today's goal">
        <div className="mt-3 flex items-center gap-5">
          <GoalRing value={today.standingMin} goal={stats.goalMin} />
          <div className="text-sm text-neutral-600">
            <p>
              {hhmm(today.standingMin)} standing of {hhmm(stats.goalMin)}.
              {today.goalMet ? ' Goal met.' : ''}
            </p>
            <p className="mt-2">{stats.recommendation.reason}</p>
            <p className="mt-2">Take a standing break every ~{stats.recommendation.sitBoutMin} min.</p>
            {stats.adaptive && <p className="mt-2">Reminders adapt to you: every ~{stats.adaptive.bestMin} min works best so far.</p>}
          </div>
        </div>
      </Section>

      <div className="grid grid-cols-2 content-start gap-4">
        <StatusTile label="Streak" value={`${stats.streak} ${stats.streak === 1 ? 'day' : 'days'}`} />
        <StatusTile label="Desk moves today" value={String(today.transitions)} />
      </div>

      <Section title="Sitting and standing per day" className="md:col-span-2">
        <DayBars stats={stats} />
        <p className="mt-2 text-xs text-neutral-600">A single sit or stand counts at most 3 h.</p>
        <div className="mt-2 flex gap-4 text-xs text-neutral-600">
          <span className="flex items-center gap-1.5"><span className="size-2.5 bg-neutral-800" /> Standing</span>
          <span className="flex items-center gap-1.5"><span className="size-2.5 bg-neutral-300" /> Sitting</span>
          <span className="flex items-center gap-1.5"><span className="h-0 w-3 border-t border-dashed border-neutral-600" /> Goal</span>
        </div>
      </Section>

      <Section title="Your rhythm" className="md:col-span-2">
        <Rhythm rhythm={stats.rhythm} />
      </Section>
    </div>
  )
}

// Standing time against the daily goal, as a ring
function GoalRing({ value, goal }: { value: number; goal: number }) {
  const r = 40
  const c = 2 * Math.PI * r
  const frac = goal > 0 ? Math.min(1, value / goal) : 0
  return (
    <svg viewBox="0 0 100 100" className="size-28 shrink-0" role="img" aria-label={`${Math.round(frac * 100)} percent of the goal`}>
      <circle cx="50" cy="50" r={r} fill="none" strokeWidth="10" className="stroke-neutral-200" />
      <circle
        cx="50" cy="50" r={r} fill="none" strokeWidth="10" strokeLinecap="round"
        className="stroke-neutral-800"
        strokeDasharray={`${frac * c} ${c}`}
        transform="rotate(-90 50 50)"
      />
      <text x="50" y="55" textAnchor="middle" className="fill-neutral-900 text-[18px] font-semibold">
        {Math.round(frac * 100)}%
      </text>
    </svg>
  )
}

// Stacked bars, standing on the bottom. Hover or focus a bar for its numbers (title).
function DayBars({ stats }: { stats: Stats }) {
  const W = 700
  const H = 180
  const n = stats.days.length
  const slot = W / n
  const bar = slot * 0.7
  const max = Math.max(stats.goalMin, ...stats.days.map((d) => d.sittingMin + d.standingMin), 1)
  const y = (min: number) => (min / max) * H
  const label = (day: string) => day.slice(8) + '.' + day.slice(5, 7) + '.'
  const every = n > 7 ? 7 : 1
  return (
    <svg viewBox={`0 0 ${W} ${H + 20}`} className="mx-auto mt-3 max-h-64 w-full" role="img" aria-label="Minutes sitting and standing per day">
      {stats.days.map((d, i) => {
        const x = i * slot + (slot - bar) / 2
        return (
          <g key={d.day}>
            <title>{`${d.day}: standing ${d.standingMin} min, sitting ${d.sittingMin} min`}</title>
            <rect x={x} y={H - y(d.standingMin)} width={bar} height={y(d.standingMin)} className="fill-neutral-800" />
            <rect x={x} y={H - y(d.standingMin) - y(d.sittingMin)} width={bar} height={y(d.sittingMin)} className="fill-neutral-300" />
            {i % every === 0 && (
              <text x={x + bar / 2} y={H + 14} textAnchor="middle" className="fill-neutral-600 text-[11px]">{label(d.day)}</text>
            )}
          </g>
        )
      })}
      <line x1="0" x2={W} y1={H - y(stats.goalMin)} y2={H - y(stats.goalMin)} strokeDasharray="4 4" className="stroke-neutral-600" />
    </svg>
  )
}

// One cell per hour, darker = more likely standing
function Rhythm({ rhythm }: { rhythm: Stats['rhythm'] }) {
  if (rhythm.length === 0) return <p className="text-sm text-neutral-500">Not enough data yet.</p>
  const top = [...rhythm].sort((a, b) => b.p - a.p).slice(0, 2).sort((a, b) => a.hour - b.hour)
  const at = (h: number) => `${String(h).padStart(2, '0')}:00`
  return (
    <>
      <p className="mt-2 mb-3 text-sm">You usually stand around {top.map((t) => at(t.hour)).join(' and ')}.</p>
      <div className="flex gap-1">
        {rhythm.map(({ hour, p }) => (
          <div key={hour} className="min-w-0 flex-1 text-center" title={`${at(hour)}: ${Math.round(p * 100)}% standing`}>
            <div className="h-8 rounded bg-neutral-800" style={{ opacity: 0.1 + 0.9 * p }} />
            <div className="mt-1 text-[10px] text-neutral-600">{hour}</div>
          </div>
        ))}
      </div>
    </>
  )
}
