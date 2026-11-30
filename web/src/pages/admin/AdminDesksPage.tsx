import { useEffect, useState } from 'react'
import { PageHeader } from '../../components/PageHeader.tsx'
import { Section } from '../../components/Section.tsx'

// A desk that moved within this many minutes counts as "moved N min ago", an older one as "idle N min"
const RECENT_MIN = 10
const POLL_MS = 10000

// One row of GET /api/health/activity. Only the desk and when it last moved, nothing about people.
type DeskActivity = { deskId: string; manufacturer: string; lastMovedMinutesAgo: number | null }

function activityText(minutesAgo: number | null) {
  if (minutesAgo === null) return 'no data'
  return minutesAgo <= RECENT_MIN ? `moved ${minutesAgo} min ago` : `idle ${minutesAgo} min`
}

// This is the Desks page the admin sees. Maintenance gets a different one: pages/maintenance/MaintenanceDesksPage.tsx
export function AdminDesksPage() {
  // null = not loaded (yet, or the backend said no)
  const [desks, setDesks] = useState<DeskActivity[] | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const res = await fetch('/api/health/activity', { signal: controller.signal })
        setDesks(res.ok ? await res.json() : null)
      } catch {
        if (!controller.signal.aborted) setDesks(null)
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
        {desks === null ? (
          <p className="text-sm text-neutral-500">Activity is not available right now.</p>
        ) : desks.length === 0 ? (
          <p className="text-sm text-neutral-500">No desks yet.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="section-title bg-neutral-100">
              <tr>
                {['Desk', 'Activity'].map((heading) => (
                  <th key={heading} className="px-3 py-2 font-medium">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {desks.map((desk) => (
                <tr key={desk.deskId}>
                  <td className="px-3 py-2">{desk.manufacturer} · {desk.deskId}</td>
                  <td className="px-3 py-2">{activityText(desk.lastMovedMinutesAgo)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </>
  )
}
