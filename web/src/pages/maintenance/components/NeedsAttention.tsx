import { useEffect, useState } from 'react'
import { Section } from '../../../components/Section.tsx'

const POLL_MS = 30_000

type StuckDesk = { mac: string; name: string | null; reason: string }

// Hidden when there are no stuck desks or the API fails: it is a hint, not a page.
export function NeedsAttention() {
  const [desks, setDesks] = useState<StuckDesk[]>([])
  useEffect(() => {
    const controller = new AbortController()
    const load = () =>
      fetch('/api/maintenance/stuck-desks', { signal: controller.signal })
        .then((res) => (res.ok ? res.json() : []))
        .then((data) => Array.isArray(data) && setDesks(data))
        .catch(() => {})
    load()
    const timer = setInterval(load, POLL_MS)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [])
  if (!desks.length) return null
  return (
    <Section
      title="Needs attention"
      className="mb-4"
      action={<span className="status status-attention">{desks.length} {desks.length === 1 ? 'desk' : 'desks'}</span>}
    >
      <ul className="mt-2 divide-y divide-neutral-200 text-sm">
        {desks.map((d) => (
          <li key={d.mac} className="flex justify-between gap-4 py-2">
            <span>
              <span className="font-medium">{d.name ?? d.mac}</span>
              {d.name && <span className="ml-2 text-xs text-neutral-500">{d.mac}</span>}
            </span>
            <span className="text-neutral-600">{d.reason}</span>
          </li>
        ))}
      </ul>
    </Section>
  )
}
