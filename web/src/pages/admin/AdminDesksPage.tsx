import { useEffect, useRef, useState } from 'react'
import { PageHeader } from '../../components/PageHeader.tsx'
import { Section } from '../../components/Section.tsx'
import { getDesk, type DeskData } from '../../api.ts'
import { DeskMap, DeskMapSkeleton } from './DeskMap.tsx'
import { ago } from '../../format.ts'
import { buildTiles, PRESENCE_TEXT, presenceFromDesk, type DbDesk, type DbUser, type DeskActivity, type Tile } from './deskMapData.ts'

const POLL_MS = 5000
const EMPTY = '—'

// One row of GET /api/presence: people who have not turned sharing off in Settings and sent a signal in the last
// 30 minutes. No history, no ranking, sorted by name, no user id.
type UserActivity = {
  name: string
  minutesAgo: number | null
  desk: 'at_desk' | 'away' | 'break'
  atDeskMinutes: number // today
}

// Being away is never described as not working. A break is away for 10 min or more.
const hoursMin = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`)

// Only a 404 means the backend has the admin API switched off; a 503 (no database) is a load error
const OFF_TEXT = 'Admin data is switched off.'
const isOff = (status: number) => status === 404

// This is the Desks page the admin sees. Maintenance gets a different one: pages/maintenance/MaintenanceDesksPage.tsx
export function AdminDesksPage() {
  // null = not loaded (yet, or failed), 'off' = the backend does not serve admin data
  const [users, setUsers] = useState<UserActivity[] | 'off' | null>(null)

  // The desk map: 'loading' until the first answer, 'off' when the admin routes answer 404, 'error' otherwise
  const [map, setMap] = useState<Tile[] | 'loading' | 'off' | 'error'>('loading')

  // Last good answer per desk: one failed desk request keeps the old tile instead of dropping the desk
  const lastDesks = useRef(new Map<string, DeskData>())

  // The one poller of this page. It pauses while the tab is hidden and reloads when the tab comes back.
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function getDeskList() {
      const ids = await (await fetch('/api/desks', { signal })).json() as string[]
      const results = await Promise.allSettled(ids.map(getDesk))
      const known = lastDesks.current
      results.forEach((r, i) => r.status === 'fulfilled' && known.set(ids[i], r.value))
      const desks = ids.flatMap((id) => known.get(id) ?? [])
      if (ids.length > 0 && desks.length === 0) throw new Error('No desk could be loaded')
      return desks
    }
    async function loadMap(presence: UserActivity[] | 'off' | null, activity: DeskActivity[] | 'off' | null) {
      try {
        const json = async <T,>(path: string) => {
          const res = await fetch(path, { signal })
          if (res.status === 404) return 'off' as const
          if (!res.ok) throw new Error(path)
          return (await res.json()) as T
        }
        const [deskList, dbDesks, users] = await Promise.all([getDeskList(), json<DbDesk[]>('/api/db/desks'), json<DbUser[]>('/api/users')])
        if (signal.aborted) return
        setMap(
          dbDesks === 'off' || users === 'off' || activity === 'off'
            ? 'off'
            : buildTiles(deskList, dbDesks, users, Array.isArray(presence) ? presence : [], Array.isArray(activity) ? activity : []),
        )
      } catch {
        if (!signal.aborted) setMap('error')
      }
    }
    async function load() {
      let presence: UserActivity[] | 'off' | null = null
      let activity: DeskActivity[] | 'off' | null = null
      try {
        const res = await fetch('/api/health/activity', { signal })
        activity = res.ok ? await res.json() : isOff(res.status) ? 'off' : null
      } catch {
        activity = null
      }
      try {
        const res = await fetch('/api/presence', { signal: controller.signal })
        setUsers(res.ok ? await res.json() : isOff(res.status) ? 'off' : null)
      } catch {
        presence = null
      }
      if (signal.aborted) return
      setUsers(presence)
      await loadMap(presence, activity)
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
      <PageHeader title="Desks" description="Live status of every desk. Assign desks on the Users page." />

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

      <Section title="User activity" className="mt-4">
        <p className="mt-2 text-sm text-neutral-600">People who have not turned off activity sharing and sent a signal in the last 30 minutes.</p>
        <details className="mt-1 mb-4 text-sm text-neutral-600">
          <summary className="w-fit cursor-pointer rounded text-neutral-900 select-none">How to read this</summary>
          <p className="mt-2">
            "At desk" means HeightHub is open and the person was active or idle for under 5 min, and (where the browser allows) the screen is unlocked.
            "Away" means locked, idle for 5 min or more, or no signal for 2 min. "On a break" is away for 10 min or more.
            "At desk today" is the total time at the desk. It says nothing about work.
          </p>
        </details>
        {users === 'off' ? (
          <p className="mt-2 text-sm text-neutral-600">{OFF_TEXT}</p>
        ) : users === null ? (
          <p className="mt-2 text-sm text-neutral-600">User activity is not available right now.</p>
        ) : users.length === 0 ? (
          <p className="mt-2 text-sm text-neutral-600">Nobody is sharing activity right now.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="text-xs font-medium text-neutral-600">
              <tr>
                {['Name', 'Status', 'At desk today', 'Last signal'].map((heading) => (
                  <th key={heading} className="border-b border-neutral-200 px-3 py-2 font-medium">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {users.map((row, i) => (
                <tr key={`${row.name}-${i}`} className={row.desk === 'break' ? 'text-neutral-500' : ''}>
                  <td className="border-b border-neutral-200 px-3 py-2">{row.name}</td>
                  <td className="border-b border-neutral-200 px-3 py-2">{PRESENCE_TEXT[presenceFromDesk(row.desk)]}</td>
                  <td className="border-b border-neutral-200 px-3 py-2 tabular-nums">{hoursMin(row.atDeskMinutes ?? 0)}</td>
                  <td className="border-b border-neutral-200 px-3 py-2 tabular-nums">{row.minutesAgo === null ? EMPTY : ago(row.minutesAgo)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </>
  )
}
