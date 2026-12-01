import { useEffect, useState } from 'react'
import { PageHeader } from '../../components/PageHeader.tsx'
import { Section } from '../../components/Section.tsx'
import { getDesks } from '../../api.ts'
import { DeskMap, DeskMapSkeleton } from './DeskMap.tsx'
import { buildTiles, type DbDesk, type DbUser, type Tile } from './deskMapData.ts'

// A desk that moved within this many minutes counts as "moved N min ago", an older one as "idle N min"
const RECENT_MIN = 10
const POLL_MS = 5000
const EMPTY = '—'

// One row of GET /api/health/activity: a desk and when it last moved. A desk belongs to one person, so this is
// personal data: the backend only serves it when ENABLE_USER_ADMIN_API=1 (404 otherwise).
type DeskActivity = { deskId: string; manufacturer: string; lastMovedMinutesAgo: number | null }

function activityText(minutesAgo: number | null) {
  if (minutesAgo === null) return 'no data'
  return minutesAgo <= RECENT_MIN ? `moved ${minutesAgo} min ago` : `idle ${minutesAgo} min`
}

// One row of GET /api/presence: only people who turned on activity sharing in Settings, and have used the app
// in the last 30 minutes. No history, no ranking: the list is sorted by name. There is no user id in it.
type UserActivity = {
  name: string
  state: 'active' | 'idle' | 'away' | 'uncertain'
  confidence: number
  minutesAgo: number | null
}

// "Idle" means at the desk without using it. It is never described as not working.
const STATE_TEXT = { active: 'Using the app', idle: 'App open, no input', away: 'Away (screen locked or no input)', uncertain: 'Uncertain' }

// The backend answers 404 (switch off) or 503 (no database) when the admin data is not served
const OFF_TEXT = 'Admin data is switched off.'
const offOrFailed = (status: number) => status === 404 || status === 503

// This is the Desks page the admin sees. Maintenance gets a different one: pages/maintenance/MaintenanceDesksPage.tsx
export function AdminDesksPage() {
  // null = not loaded (yet, or failed), 'off' = the backend does not serve admin data
  const [desks, setDesks] = useState<DeskActivity[] | 'off' | null>(null)
  const [users, setUsers] = useState<UserActivity[] | 'off' | null>(null)

  // The desk map: 'loading' until the first answer, 'off' when the admin routes answer 404, 'error' otherwise
  const [map, setMap] = useState<Tile[] | 'loading' | 'off' | 'error'>('loading')

  // The one poller of this page. It pauses while the tab is hidden and reloads when the tab comes back.
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function loadMap(presence: UserActivity[] | 'off' | null) {
      try {
        const json = async <T,>(path: string) => {
          const res = await fetch(path, { signal })
          if (res.status === 404) return 'off' as const
          if (!res.ok) throw new Error(path)
          return (await res.json()) as T
        }
        const [desks, dbDesks, users] = await Promise.all([getDesks(), json<DbDesk[]>('/api/db/desks'), json<DbUser[]>('/api/users')])
        if (signal.aborted) return
        setMap(dbDesks === 'off' || users === 'off' ? 'off' : buildTiles(desks, dbDesks, users, Array.isArray(presence) ? presence : []))
      } catch {
        if (!signal.aborted) setMap('error')
      }
    }
    async function load() {
      let presence: UserActivity[] | 'off' | null = null
      try {
        const res = await fetch('/api/health/activity', { signal: controller.signal })
        setDesks(res.ok ? await res.json() : offOrFailed(res.status) ? 'off' : null)
      } catch {
        if (!controller.signal.aborted) setDesks(null)
      }
      try {
        const res = await fetch('/api/presence', { signal: controller.signal })
        presence = res.ok ? await res.json() : offOrFailed(res.status) ? 'off' : null
      } catch {
        presence = null
      }
      if (signal.aborted) return
      setUsers(presence)
      await loadMap(presence)
    }
    const tick = () => {
      if (document.visibilityState === 'visible') load()
    }
    tick()
    const timer = setInterval(tick, POLL_MS)
    document.addEventListener('visibilitychange', tick)
    return () => {
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])

  return (
    <>
      <PageHeader title="Desks" description="Manage all desks and who they are assigned to." />

      <Section title="Desk map" className="mb-4">
        {map === 'loading' ? (
          <DeskMapSkeleton />
        ) : map === 'off' ? (
          <p className="text-sm text-neutral-600">Admin data is switched off on this server.</p>
        ) : map === 'error' ? (
          <p className="text-sm text-neutral-600">The desk map is not available right now.</p>
        ) : (
          <DeskMap tiles={map} />
        )}
      </Section>

      <Section title="Desk activity">
        {desks === 'off' ? (
          <p className="mt-2 text-sm text-neutral-600">{OFF_TEXT}</p>
        ) : desks === null ? (
          <p className="mt-2 text-sm text-neutral-600">Activity is not available right now.</p>
        ) : desks.length === 0 ? (
          <p className="mt-2 text-sm text-neutral-600">No desks yet.</p>
        ) : (
          <table className="mt-3 w-full text-left text-sm">
            <thead className="section-title">
              <tr>
                {['Desk', 'Activity'].map((heading) => (
                  <th key={heading} className="px-3 py-2 font-medium">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {desks.map((desk) => (
                <tr key={desk.deskId} className="border-t border-neutral-200">
                  <td className="px-3 py-2 tabular-nums">{desk.manufacturer} · {desk.deskId}</td>
                  <td className="px-3 py-2 tabular-nums">{activityText(desk.lastMovedMinutesAgo)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Section title="User activity" className="mt-4">
        <p className="mt-2 text-sm text-neutral-600">People who turned on sharing and used the app in the last 30 minutes.</p>
        <details className="mt-1 mb-4 text-sm text-neutral-600">
          <summary className="w-fit cursor-pointer rounded text-neutral-900 select-none">How to read this</summary>
          <p className="mt-2">
            The status is an estimate with a confidence. "Using the app" is recent input in HeightHub, "App open, no input"
            is the app open without recent input, and "Away" means the screen is locked (only for people who allowed
            screen-lock detection) or there was no input for a while. It says nothing about work.
          </p>
        </details>
        {users === 'off' ? (
          <p className="mt-2 text-sm text-neutral-600">{OFF_TEXT}</p>
        ) : users === null ? (
          <p className="mt-2 text-sm text-neutral-600">User activity is not available right now.</p>
        ) : users.length === 0 ? (
          <p className="mt-2 text-sm text-neutral-600">Nobody has turned on activity sharing.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="section-title">
              <tr>
                {['Name', 'Status', 'Confidence', 'Last signal'].map((heading) => (
                  <th key={heading} className="px-3 py-2 font-medium">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {users.map((row, i) => (
                <tr key={`${row.name}-${i}`} className={`border-t border-neutral-200 ${row.state === 'uncertain' ? 'text-neutral-400' : ''}`}>
                  <td className="px-3 py-2">{row.name}</td>
                  <td className="px-3 py-2">{STATE_TEXT[row.state] ?? EMPTY}</td>
                  <td className="px-3 py-2">
                    <span className="flex items-center gap-2 tabular-nums">
                      <span className="h-1.5 w-16 overflow-hidden rounded-full bg-neutral-200" aria-hidden>
                        <span className="block h-full rounded-full bg-neutral-400" style={{ width: `${Math.round(row.confidence * 100)}%` }} />
                      </span>
                      <span className="text-neutral-600">{Math.round(row.confidence * 100)}%</span>
                    </span>
                  </td>
                  <td className="px-3 py-2 tabular-nums">{row.minutesAgo === null ? EMPTY : `${row.minutesAgo} min ago`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </>
  )
}
