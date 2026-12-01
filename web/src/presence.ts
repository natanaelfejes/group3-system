// The presence heartbeat (docs/health-logic.md, "Time at the desk"). On by default; the choice is kept per person in
// this browser only (localStorage '0' = off), because there is no server-side consent flag until login is connected.
import { useEffect, useState, useSyncExternalStore } from 'react'

const STORAGE_PREFIX = 'heighthub.shareActivity.'
const CHANGED = 'heighthub:share-activity'

export const HEARTBEAT_MS = 30_000

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const memory = new Map<string, boolean>() // the choice for this page load, used when localStorage is blocked

export function loadShareActivity(userId: string | undefined): boolean {
  if (!userId) return false
  try {
    const stored = localStorage.getItem(STORAGE_PREFIX + userId)
    if (stored !== null) return stored !== '0'
  } catch {
    // blocked: use the memory
  }
  return memory.get(userId) ?? true
}

export function saveShareActivity(userId: string | undefined, on: boolean) {
  if (!userId) return
  memory.set(userId, on)
  try {
    localStorage.setItem(STORAGE_PREFIX + userId, on ? '1' : '0')
  } catch {
    // kept in memory only
  }
  if (!on && UUID.test(userId)) {
    fetch('/api/presence/heartbeat', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId }),
      keepalive: true,
    }).catch(() => {}) // the backend drops the entry after 30 minutes anyway
  }
  window.dispatchEvent(new Event(CHANGED))
}

// The switch's current value. Follows changes made in Settings and in other tabs.
export function useShareActivity(userId: string | undefined): boolean {
  return useSyncExternalStore(
    (notify) => {
      window.addEventListener(CHANGED, notify)
      window.addEventListener('storage', notify)
      return () => {
        window.removeEventListener(CHANGED, notify)
        window.removeEventListener('storage', notify)
      }
    },
    () => loadShareActivity(userId),
  )
}

// Screen-lock detection (Chromium only). Used only once the permission is granted; the prompt opens from a button
// (the notice, Settings), never by itself.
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
const IDLE_MS = 5 * 60_000
const DETECTOR_MS = 60_000 // the smallest threshold IdleDetector allows

// Asks from a button click, then restarts the detectors.
export async function askLockDetection(): Promise<boolean> {
  const granted = await requestLockDetection()
  if (granted) window.dispatchEvent(new Event(LOCK_EVENT))
  return granted
}

export async function lockDetectionGranted(): Promise<boolean> {
  try {
    return canDetectLock && (await navigator.permissions.query({ name: 'idle-detection' as PermissionName })).state === 'granted'
  } catch {
    return false
  }
}

const NOTICE_PREFIX = 'heighthub.deskNoticeSeen.'
const noticeSeen = new Set<string>() // for this page load, used when localStorage is blocked

export function useDeskNoticeSeen(userId: string | undefined): [boolean, () => void] {
  const [, redraw] = useState(0)
  let seen = !userId || noticeSeen.has(userId)
  if (!seen) {
    try {
      seen = localStorage.getItem(NOTICE_PREFIX + userId) === '1'
    } catch {
      // blocked: shown until closed in this page load
    }
  }
  return [
    seen,
    () => {
      if (!userId) return
      noticeSeen.add(userId)
      try {
        localStorage.setItem(NOTICE_PREFIX + userId, '1')
      } catch {
        // kept in memory only
      }
      redraw((n) => n + 1)
    },
  ]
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

async function startLockDetector(signal: AbortSignal, thresholdMs = DETECTOR_MS): Promise<Detector | null> {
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

// While the switch is on, tells the backend every 30 s: the detector's user and screen state when it is allowed,
// else "active" (an open browser counts as present; a closed laptop or browser stops the beats, and the server then
// says away after 2 min). It never sends which key, any text or any coordinates.
export function useActivityHeartbeat(userId: string | undefined) {
  const on = useShareActivity(userId)
  const epoch = useLockEpoch()
  useEffect(() => {
    if (!on || !userId || !UUID.test(userId)) return // the demo login ids are not uuids
    let detector: Detector | null = null
    let idleSince = 0 // when the detector's idle began: its threshold before the change event
    const abort = new AbortController()
    startLockDetector(abort.signal).then((d) => {
      if (abort.signal.aborted || !d) return
      detector = d
      if (d.userState === 'idle') idleSince = Date.now() - DETECTOR_MS
      d.addEventListener('change', () => {
        if (d.userState === 'idle') idleSince = Date.now() - DETECTOR_MS
      })
    })

    const timer = setInterval(() => {
      if (!loadShareActivity(userId)) return
      const state = detector ? (detector.screenState === 'locked' ? 'locked' : detector.userState) : 'active'
      fetch('/api/presence/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, state, idleMs: state === 'idle' ? Date.now() - idleSince : undefined }),
        keepalive: true,
      }).catch(() => {}) // the next beat follows
    }, HEARTBEAT_MS)

    return () => {
      clearInterval(timer)
      abort.abort() // stops the IdleDetector too
    }
  }, [on, userId, epoch])
}

// True while the screen is locked or the person has been idle 5 min, and only when lock detection is allowed.
// The dashboard stops polling and alerting meanwhile.
export function useAway(): boolean {
  const [away, setAway] = useState(false)
  const epoch = useLockEpoch()
  useEffect(() => {
    const abort = new AbortController()
    startLockDetector(abort.signal, IDLE_MS).then((d) => {
      if (abort.signal.aborted || !d) return
      const update = () => setAway(d.screenState === 'locked' || d.userState === 'idle')
      d.addEventListener('change', update)
      update()
    })
    return () => abort.abort()
  }, [epoch])
  return away
}
