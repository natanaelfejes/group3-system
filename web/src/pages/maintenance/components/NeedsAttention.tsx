import { useEffect, useState } from 'react'
import { Section } from '../../../components/Section.tsx'

const POLL_MS = 30_000

type Flag = { deskId: string; name: string | null; mac: string; metric: string; reason: string }

// Desks with unusual usage or errors, or that stopped short of their target. Hidden when there are none,
// or when the API is off (404) or fails: it is a hint, not a page.
export function NeedsAttention() {
  const [flags, setFlags] = useState<Flag[]>([])
  useEffect(() => {
    const controller = new AbortController()
    const load = () =>
      fetch('/api/maintenance/anomalies', { signal: controller.signal })
        .then((res) => (res.ok ? res.json() : []))
        .then((data) => Array.isArray(data) && setFlags(data))
        .catch(() => {})
    load()
    const timer = setInterval(load, POLL_MS)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [])
  if (!flags.length) return null
  // one row per desk, its reasons joined
  const byDesk = new Map<string, { name: string | null; mac: string; reasons: string[] }>()
  for (const f of flags) {
    const row = byDesk.get(f.deskId) ?? { name: f.name, mac: f.mac, reasons: [] }
    row.reasons.push(f.reason)
    byDesk.set(f.deskId, row)
  }
  return (
    <Section
      title="Needs attention"
      className="mb-4"
      action={<span className="status status-attention">{byDesk.size} {byDesk.size === 1 ? 'desk' : 'desks'}</span>}
    >
      <ul className="mt-2 divide-y divide-neutral-200 text-sm">
        {[...byDesk].map(([deskId, d]) => (
          <li key={deskId} className="flex justify-between gap-4 py-2">
            <span>
              <span className="font-medium">{d.name ?? d.mac}</span>
              {d.name && <span className="ml-2 text-xs text-neutral-500">{d.mac}</span>}
            </span>
            <span className="text-neutral-600">{d.reasons.join(' · ')}</span>
          </li>
        ))}
      </ul>
    </Section>
  )
}
