// "Active in the app" signal (see docs/health-logic.md, Presence signal).
// A web page only sees input inside its own tab, so this says "the user used HeightHub", nothing more.
// It is off until the user turns it on in Settings. The choice is kept in this browser only (localStorage):
// there is no server-side consent flag until login is connected.
import { useEffect, useState } from 'react'

const STORAGE_KEY = 'heighthub.shareActivity'
const CHANGED = 'heighthub:share-activity'

// How often we send a heartbeat, in ms. Only when there was input since the last one.
export const HEARTBEAT_MS = 30_000
// Input events are noted at most this often, so mousemove costs next to nothing.
const NOTE_EVERY_MS = 1000

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Wrapped in try/catch: storage can be blocked (private window, site data off). Then it is simply off.
export function loadShareActivity(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function saveShareActivity(on: boolean) {
  try {
    localStorage.setItem(STORAGE_KEY, on ? '1' : '0')
  } catch {
    // not saved: it stays on or off until the page is closed
  }
  window.dispatchEvent(new Event(CHANGED))
}

// The switch's current value. Follows changes made in Settings and in other tabs.
export function useShareActivity(): boolean {
  const [on, setOn] = useState(loadShareActivity)
  useEffect(() => {
    const update = () => setOn(loadShareActivity())
    window.addEventListener(CHANGED, update)
    window.addEventListener('storage', update)
    return () => {
      window.removeEventListener(CHANGED, update)
      window.removeEventListener('storage', update)
    }
  }, [])
  return on
}

// While the switch is on and a user is logged in, tells the backend every 30 s that the user used the app.
// It only remembers THAT something happened and when: never which key, any text or any coordinates.
export function useActivityHeartbeat(userId: string | undefined) {
  const on = useShareActivity()
  useEffect(() => {
    if (!on || !userId || !UUID.test(userId)) return // the demo login ids are not uuids
    let sawInput = false
    let lastNoted = 0
    const note = () => {
      const now = Date.now()
      if (now - lastNoted < NOTE_EVERY_MS) return
      lastNoted = now
      sawInput = true
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') note()
    }
    const events = ['mousemove', 'keydown', 'scroll', 'click'] as const
    for (const name of events) window.addEventListener(name, note, { passive: true, capture: true })
    document.addEventListener('visibilitychange', onVisible)

    const timer = setInterval(() => {
      if (!sawInput) return
      sawInput = false
      fetch('/api/presence/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
        keepalive: true,
      }).catch(() => {}) // a missed heartbeat is fine, the next one follows
    }, HEARTBEAT_MS)

    return () => {
      for (const name of events) window.removeEventListener(name, note, { capture: true })
      document.removeEventListener('visibilitychange', onVisible)
      clearInterval(timer)
    }
  }, [on, userId])
}
