import { useState, type CSSProperties } from 'react'
import { loadUser } from '../auth.ts'
import { PageHeader } from '../components/PageHeader.tsx'
import { Section } from '../components/Section.tsx'
import { StatusTile } from '../components/StatusTile.tsx'
import { useStats } from '../stats.ts'
import type { Stats } from '../types.ts'

const hhmm = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`)

export function StatsPage() {
  const userId = loadUser()?.user_id
  const [days, setDays] = useState<7 | 28>(7)
  const state = useStats(userId, days)

  return (
    <>
      <PageHeader title="Stats" description="How much you sat and stood at your desk.">
        <div className="segmented">
          {([7, 28] as const).map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => setDays(d)}
            >
              <span className="whitespace-nowrap">{d} days</span>
            </button>
          ))}
        </div>
      </PageHeader>

      {state.kind === 'loading' ? (
        <div className="grid gap-4 md:grid-cols-2" aria-busy="true">{[0, 1].map((i) => <div key={i} className="card h-44 animate-pulse bg-neutral-50" />)}</div>
      ) : state.kind === 'error' ? (
        <p role={state.isError ? 'alert' : undefined} className={state.isError ? 'rounded-xl border tint-danger p-5 text-sm text-danger' : 'card p-5 text-sm text-neutral-600'}>{state.message}</p>
      ) : state.stats.days.length === 0 ? (
        <p className="card p-5 text-sm text-neutral-600">No data yet. Move your desk and check back.</p>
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
          <div className="text-sm text-neutral-600 tabular-nums">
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
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-neutral-600">
          <span className="flex items-center gap-1.5"><span className="size-2.5 bg-blue-600" /> Standing</span>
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
        className="draw-ring stroke-blue-600"
        strokeDasharray={`${frac * c} ${c}`}
        transform="rotate(-90 50 50)"
      />
      {/* SVG text: sizes follow the chart's own coordinates, not the type scale */}
      <text x="50" y="55" textAnchor="middle" className="fill-neutral-900 text-[18px] font-semibold tabular-nums">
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
    <svg viewBox={`0 0 ${W} ${H + 20}`} className="mx-auto tabular-nums mt-3 max-h-64 w-full" role="img" aria-label="Minutes sitting and standing per day">
      {stats.days.map((d, i) => {
        const x = i * slot + (slot - bar) / 2
        return (
          <g key={d.day}>
            <title>{`${d.day}: standing ${d.standingMin} min, sitting ${d.sittingMin} min`}</title>
            <g className="grow-y" style={{ '--d': `${Math.min(i, 14) * 30}ms` } as CSSProperties}>
              <rect x={x} y={H - y(d.standingMin)} width={bar} height={y(d.standingMin)} className="fill-blue-600" />
              <rect x={x} y={H - y(d.standingMin) - y(d.sittingMin)} width={bar} height={y(d.sittingMin)} className="fill-neutral-300" />
            </g>
            {/* SVG text, sized in chart units like the 18px one above */}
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

// One cell per hour: the more likely you stand, the stronger the blue. The two best hours are full strength.
// Hover or focus a cell for the percentage.
function Rhythm({ rhythm }: { rhythm: Stats['rhythm'] }) {
  if (rhythm.length === 0) return <p className="mt-2 text-sm text-neutral-500">Not enough data yet.</p>
  const topHours = [...rhythm].sort((a, b) => b.p - a.p).slice(0, 2).map((t) => t.hour).sort((a, b) => a - b)
  const at = (h: number) => `${String(h).padStart(2, '0')}:00`
  const shade = (pct: number) => `color-mix(in oklab, var(--color-blue-600) ${pct}%, var(--color-neutral-200))`
  return (
    <>
      <p className="mt-2 mb-4 text-sm">You usually stand around {topHours.map(at).join(' and ')}.</p>
      <div className="flex gap-1">
        {rhythm.map(({ hour, p }) => {
          const top = topHours.includes(hour)
          const text = `${at(hour)}: ${Math.round(p * 100)}% standing`
          return (
            <div key={hour} className="min-w-0 flex-1 text-center">
              <div
                tabIndex={0}
                role="img"
                aria-label={text}
                title={text}
                className={`fade-in h-10 rounded-md ${top ? 'ring-2 ring-blue-600 ring-offset-2 ring-offset-white' : ''}`}
                style={{ backgroundColor: shade(top ? 100 : 15 + 65 * p), '--d': `${hour * 15}ms` } as CSSProperties}
              />
              <div className={`mt-1 text-xs tabular-nums ${top ? 'font-semibold text-neutral-900' : 'text-neutral-600'}`}>{hour}</div>
            </div>
          )
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-neutral-600">
        <span>Less</span>
        {[0, 0.33, 0.66, 1].map((p) => (
          <span key={p} className="size-3 rounded-sm" style={{ backgroundColor: shade(15 + 65 * p) }} />
        ))}
        <span>More likely standing</span>
        <span className="ml-3 size-3 rounded-sm bg-blue-600" />
        <span>Top 2 hours</span>
      </div>
    </>
  )
}
