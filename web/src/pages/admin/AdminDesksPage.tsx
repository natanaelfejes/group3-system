import { useEffect, useState } from 'react'
import { PageHeader } from '../../components/PageHeader.tsx'
import { Section } from '../../components/Section.tsx'

// A desk that moved within this many minutes counts as "moved N min ago", an older one as "idle N min"
const RECENT_MIN = 10
const POLL_MS = 10000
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
  desk: 'at_desk' | 'away' | 'break' // the same at-desk signal the reminders use
  atDeskMinutes: number // today
}

// Being away is never described as not working. A break is away for 10 min or more.
const DESK_TEXT = { at_desk: 'At desk', away: 'Away', break: 'On a break' }
const hoursMin = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`)

// The backend answers 404 (switch off) or 503 (no database) when the admin data is not served
const OFF_TEXT = 'Admin data is switched off.'
const offOrFailed = (status: number) => status === 404 || status === 503

// This is the Desks page the admin sees. Maintenance gets a different one: pages/maintenance/MaintenanceDesksPage.tsx
export function AdminDesksPage() {
  // null = not loaded (yet, or failed), 'off' = the backend does not serve admin data
  const [desks, setDesks] = useState<DeskActivity[] | 'off' | null>(null)
  const [users, setUsers] = useState<UserActivity[] | 'off' | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const res = await fetch('/api/health/activity', { signal: controller.signal })
        setDesks(res.ok ? await res.json() : offOrFailed(res.status) ? 'off' : null)
      } catch {
        if (!controller.signal.aborted) setDesks(null)
      }
      try {
        const res = await fetch('/api/presence', { signal: controller.signal })
        setUsers(res.ok ? await res.json() : offOrFailed(res.status) ? 'off' : null)
      } catch {
        if (!controller.signal.aborted) setUsers(null)
      }
    }
    load()
    const timer = setInterval(load, POLL_MS)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [])

  return (
    <>
      <PageHeader title="Desks" description="Manage all desks and who they are assigned to." />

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
            "At desk" means the person is using the computer: active or idle for under 5 min, and the screen is not locked.
            "Away" means locked, idle for 5 min or more, or no signal for 2 min. "On a break" is away for 10 min or more.
            "At desk today" is the total time at the desk. It says nothing about work.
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
                {['Name', 'Status', 'At desk today', 'Last signal'].map((heading) => (
                  <th key={heading} className="px-3 py-2 font-medium">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {users.map((row, i) => (
                <tr key={`${row.name}-${i}`} className={`border-t border-neutral-200 ${row.desk === 'break' ? 'text-neutral-500' : ''}`}>
                  <td className="px-3 py-2">{row.name}</td>
                  <td className="px-3 py-2">{DESK_TEXT[row.desk] ?? EMPTY}</td>
                  <td className="px-3 py-2 tabular-nums">{hoursMin(row.atDeskMinutes ?? 0)}</td>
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
