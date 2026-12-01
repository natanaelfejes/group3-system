// "Active in the app" signal (see docs/health-logic.md, Presence signal).
// A web page only sees input inside its own tab, so this says "the user used HeightHub", nothing more.
// It is ON by default (the app counts time only while you are at your desk) and the person can turn it off in
// Settings. The choice is kept per person in this browser only (localStorage, heighthub.shareActivity.<userId>, '0' =
// off): there is no server-side consent flag until login is connected. Turning it off asks the backend to forget the
// person at once.
import { useEffect, useState } from 'react'

const STORAGE_PREFIX = 'heighthub.shareActivity.'
const CHANGED = 'heighthub:share-activity'

// How often we send a heartbeat, in ms. Sent with the state (active, idle or locked).
export const HEARTBEAT_MS = 30_000
// Input events are noted at most this often, so mousemove costs next to nothing.
const NOTE_EVERY_MS = 1000

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Wrapped in try/catch: storage can be blocked (private window, site data off). Then it is off (a choice that cannot
// be saved is not assumed). Only the given person's own flag is read: nobody inherits another person's choice.
export function loadShareActivity(userId: string | undefined): boolean {
  if (!userId) return false
  try {
    return localStorage.getItem(STORAGE_PREFIX + userId) !== '0'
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

// Screen-lock detection (Chromium only). It is used only when the permission was already granted, so a heartbeat
// never opens a prompt by itself. The prompt opens once, at the first click in the app (useAskLockOnFirstClick);
// Settings has a button to ask again. Refused or unsupported: the page falls back to Page Visibility and input events.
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

export const DESK_NOTICE = "HeightHub counts time only while you're at your desk. Your admin sees At desk / On a break / Away."

const LOCK_EVENT = 'heighthub:lock-permission'
const ASKED_KEY = 'heighthub.lockAsked'
const IDLE_MS = 5 * 60_000 // the fallback: no input for this long counts as idle

// Asks for the screen-lock permission once, on the first click (a prompt needs a user gesture), when the person
// shares activity. A refusal is silent. The detectors restart when it is granted.
export function useAskLockOnFirstClick(userId: string | undefined) {
  useEffect(() => {
    if (!userId || !canDetectLock) return
    let asked = false
    try {
      asked = localStorage.getItem(ASKED_KEY) === '1'
    } catch {
      asked = true // cannot remember that we asked: do not ask on every visit
    }
    if (asked) return
    const onClick = async () => {
      if (!loadShareActivity(userId)) return // asks later, at the first click while sharing is on
      document.removeEventListener('click', onClick, true)
      try {
        localStorage.setItem(ASKED_KEY, '1')
      } catch {
        // asked again next visit
      }
      if (await requestLockDetection()) window.dispatchEvent(new Event(LOCK_EVENT))
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [userId])
}

// Changes when the permission was just granted, so the effects that start a detector run again.
function useLockEpoch(): number {
  const [n, setN] = useState(0)
  useEffect(() => {
    const bump = () => setN((v) => v + 1)
    window.addEventListener(LOCK_EVENT, bump)
    return () => window.removeEventListener(LOCK_EVENT, bump)
  }, [])
  return n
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
  const epoch = useLockEpoch()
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
    const events = ['mousemove', 'keydown', 'scroll', 'click', 'touchstart'] as const
    for (const name of events) window.addEventListener(name, note, { passive: true, capture: true })
    document.addEventListener('visibilitychange', onVisible)

    // "active" if there was input in the last 60 s and the tab is visible, else "idle" (a hidden tab or no input: the
    // server counts 5 min of idle as away); "locked" only from the detector
    let detector: Detector | null = null
    const abort = new AbortController()
    startLockDetector(abort.signal).then((d) => {
      if (!abort.signal.aborted) detector = d
    })

    const timer = setInterval(() => {
      const locked = detector?.screenState === 'locked'
      const state = locked ? 'locked' : !document.hidden && Date.now() - lastInput < 60_000 ? 'active' : 'idle'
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
  }, [on, userId, epoch])
}

// True while the screen is locked or the person has had no input for 5 min, when "Detect screen lock" is allowed.
// Without the permission it is always false. The dashboard stops polling and alerting meanwhile.
export function useAway(): boolean {
  const [away, setAway] = useState(false)
  const epoch = useLockEpoch()
  useEffect(() => {
    const abort = new AbortController()
    let stopFallback = () => {}
    startLockDetector(abort.signal, IDLE_MS).then((d) => {
      if (abort.signal.aborted) return
      if (d) {
        const update = () => setAway(d.screenState === 'locked' || d.userState === 'idle')
        d.addEventListener('change', update)
        update()
        return
      }
      // No detector (not Chromium, or not allowed): no input for 5 min counts as away. A hidden tab gets no input.
      let last = Date.now()
      const note = () => (last = Date.now())
      const events = ['mousemove', 'keydown', 'scroll', 'click', 'touchstart'] as const
      for (const name of events) window.addEventListener(name, note, { passive: true, capture: true })
      document.addEventListener('visibilitychange', note)
      const timer = setInterval(() => setAway(Date.now() - last >= IDLE_MS), 15_000)
      stopFallback = () => {
        for (const name of events) window.removeEventListener(name, note, { capture: true })
        document.removeEventListener('visibilitychange', note)
        clearInterval(timer)
        setAway(false)
      }
    })
    return () => {
      abort.abort()
      stopFallback()
    }
  }, [epoch])
  return away
}
