// "Active in the app" signal (see docs/health-logic.md, Presence signal).
// A web page only sees input inside its own tab, so this says "the user used HeightHub", nothing more.
// It is off until the user turns it on in Settings. The choice is kept per person in this browser only
// (localStorage, heighthub.shareActivity.<userId>): there is no server-side consent flag until login is connected.
// Turning it off also asks the backend to forget the person at once.
import { useEffect, useState } from 'react'

const STORAGE_PREFIX = 'heighthub.shareActivity.'
const CHANGED = 'heighthub:share-activity'

// How often we send a heartbeat, in ms. Sent with the state (active, idle or locked).
export const HEARTBEAT_MS = 30_000
// Input events are noted at most this often, so mousemove costs next to nothing.
const NOTE_EVERY_MS = 1000

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Wrapped in try/catch: storage can be blocked (private window, site data off). Then it is simply off.
// Only the given person's own flag is read: nobody inherits another person's choice on a shared browser.
export function loadShareActivity(userId: string | undefined): boolean {
  if (!userId) return false
  try {
    return localStorage.getItem(STORAGE_PREFIX + userId) === '1'
  } catch {
    return false
  }
}

export function saveShareActivity(userId: string | undefined, on: boolean) {
  if (!userId) return
  try {
    localStorage.setItem(STORAGE_PREFIX + userId, on ? '1' : '0')
  } catch {
    // not saved: it stays on or off until the page is closed
  }
  if (!on && UUID.test(userId)) {
    fetch('/api/presence/heartbeat', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId }),
      keepalive: true,
    }).catch(() => {}) // if it fails, the entry is dropped by the backend after 30 minutes anyway
  }
  window.dispatchEvent(new Event(CHANGED))
}

// The switch's current value for this person. Follows changes made in Settings and in other tabs.
export function useShareActivity(userId: string | undefined): boolean {
  const [, bump] = useState(0)
  useEffect(() => {
    const update = () => bump((n) => n + 1)
    window.addEventListener(CHANGED, update)
    window.addEventListener('storage', update)
    return () => {
      window.removeEventListener(CHANGED, update)
      window.removeEventListener('storage', update)
    }
  }, [])
  return loadShareActivity(userId)
}

// Screen-lock detection (Chromium only). It is used only when the permission was already granted
// (Settings has the button), so the heartbeat never opens a prompt by itself.
type Detector = {
  userState: 'active' | 'idle'
  screenState: 'locked' | 'unlocked'
  start(o: object): Promise<void>
  addEventListener(type: 'change', fn: () => void): void
}
type DetectorCtor = { new (): Detector; requestPermission(): Promise<string> }
const IdleDetectorApi = (window as unknown as { IdleDetector?: DetectorCtor }).IdleDetector

export const canDetectLock = IdleDetectorApi !== undefined

export async function requestLockDetection(): Promise<boolean> {
  try {
    return (await IdleDetectorApi?.requestPermission()) === 'granted'
  } catch {
    return false
  }
}

async function startLockDetector(signal: AbortSignal, thresholdMs = 60_000): Promise<Detector | null> {
  if (!IdleDetectorApi) return null
  try {
    const status = await navigator.permissions.query({ name: 'idle-detection' as PermissionName })
    if (status.state !== 'granted') return null
    const detector = new IdleDetectorApi()
    await detector.start({ threshold: thresholdMs, signal })
    return detector
  } catch {
    return null
  }
}

// While the switch is on and a user is logged in, tells the backend every 30 s whether the app was used lately
// (active), not (idle), or the screen is locked.
// It only remembers THAT something happened and when: never which key, any text or any coordinates.
export function useActivityHeartbeat(userId: string | undefined) {
  const on = useShareActivity(userId)
  useEffect(() => {
    if (!on || !userId || !UUID.test(userId)) return // the demo login ids are not uuids
    let lastInput = 0 // no input seen yet: the first beat is idle until the person does something
    let lastNoted = 0
    const note = () => {
      const now = Date.now()
      if (now - lastNoted < NOTE_EVERY_MS) return
      lastNoted = now
      lastInput = now
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') note()
    }
    const events = ['mousemove', 'keydown', 'scroll', 'click'] as const
    for (const name of events) window.addEventListener(name, note, { passive: true, capture: true })
    document.addEventListener('visibilitychange', onVisible)

    // "active" if there was input in the last 60 s, else "idle"; "locked" only from the detector
    let detector: Detector | null = null
    const abort = new AbortController()
    startLockDetector(abort.signal).then((d) => {
      if (!abort.signal.aborted) detector = d
    })

    const timer = setInterval(() => {
      const locked = detector?.screenState === 'locked'
      const state = locked ? 'locked' : Date.now() - lastInput < 60_000 ? 'active' : 'idle'
      if (!loadShareActivity(userId)) return // never send for a person whose own switch is not on
      fetch('/api/presence/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, state }),
        keepalive: true,
      }).catch(() => {}) // a missed heartbeat is fine, the next one follows
    }, HEARTBEAT_MS)

    return () => {
      for (const name of events) window.removeEventListener(name, note, { capture: true })
      document.removeEventListener('visibilitychange', onVisible)
      clearInterval(timer)
      abort.abort() // stops the IdleDetector too
    }
  }, [on, userId])
}

// True while the screen is locked or the person has had no input for 5 min, when "Detect screen lock" is allowed.
// Without the permission it is always false. The dashboard stops polling and alerting meanwhile.
export function useAway(): boolean {
  const [away, setAway] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    startLockDetector(abort.signal, 5 * 60_000).then((d) => {
      if (!d || abort.signal.aborted) return
      const update = () => setAway(d.screenState === 'locked' || d.userState === 'idle')
      d.addEventListener('change', update)
      update()
    })
    return () => abort.abort()
  }, [])
  return away
}
