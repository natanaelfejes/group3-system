import { useEffect, useState } from 'react'
import { Section } from '../../../components/Section.tsx'

type Flag = { deskId: string; name: string; metric: string; reason: string }

// Desks with unusual usage or errors, or that stopped short of their target. Hidden when there are none,
// or when the API is off (404) or fails: it is a hint, not a page.
export function NeedsAttention() {
  const [flags, setFlags] = useState<Flag[]>([])
  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/maintenance/anomalies', { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => Array.isArray(data) && setFlags(data))
      .catch(() => {})
    return () => controller.abort()
  }, [])
  if (!flags.length) return null
  return (
    <Section title="Needs attention" className="mb-4">
      <ul className="mt-2 divide-y divide-neutral-200 text-sm">
        {flags.map((f) => (
          <li key={`${f.deskId}-${f.metric}`} className="flex justify-between gap-4 py-2">
            <span className="font-medium">{f.name}</span>
            <span className="text-neutral-600">{f.reason}</span>
          </li>
        ))}
      </ul>
    </Section>
  )
}
