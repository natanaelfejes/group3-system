import { useEffect, useState } from 'react'
import type { Stats } from './types.ts'

type State = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ok'; stats: Stats }

// Loads again when the user or the range changes. A late answer for an older request is dropped.
export function useStats(userId: string | undefined, days: 7 | 28): State {
  const [stored, setStored] = useState<{ key: string; state: State } | null>(null)
  const key = `${userId}:${days}`
  useEffect(() => {
    if (!userId) return
    const controller = new AbortController()
    const show = (state: State) => {
      if (!controller.signal.aborted) setStored({ key, state })
    }
    fetch(`/api/stats/${encodeURIComponent(userId)}?days=${days}`, { signal: controller.signal })
      .then(async (res) => {
        if (res.ok) return show({ kind: 'ok', stats: await res.json() })
        show({
          kind: 'error',
          message:
            res.status === 404
              ? 'Stats need the admin API on until login is connected.'
              : res.status === 400
              ? 'No stats for this account yet (it needs a real user).'
              : res.status === 503
                ? 'Stats are not available right now.'
                : 'Stats could not be loaded.',
        })
      })
      .catch(() => show({ kind: 'error', message: 'Stats could not be loaded.' }))
    return () => controller.abort()
  }, [userId, days, key])
  if (!userId) return { kind: 'error', message: 'Log in to see your stats.' }
  return stored?.key === key ? stored.state : { kind: 'loading' }
}
