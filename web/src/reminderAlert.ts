// Alerts for the stand-up reminder: transition check, notification, beep, tab title, sound setting.

const SOUND_KEY = 'reminderSound'

// True only when a reminder appears or changes action (e.g. stand to sit), not on every poll.
export const reminderAppeared = (before: string | null, now: string | null): boolean => !!now && before !== now

export function soundEnabled(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) !== 'off'
  } catch {
    return true
  }
}

export function setSoundEnabled(on: boolean) {
  try {
    localStorage.setItem(SOUND_KEY, on ? 'on' : 'off')
  } catch {
    // not saved, fine
  }
}

// One shared context, made and resumed from a click (browsers block audio before a user gesture).
let ctx: AudioContext | null = null
export function primeAudio() {
  try {
    ctx ??= new AudioContext()
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
  } catch {
    // no audio
  }
}

// A short soft beep. Silent unless the context was primed and is running.
export function beep() {
  try {
    if (!ctx || ctx.state !== 'running') return
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    gain.gain.value = 0.1
    osc.frequency.value = 660
    osc.connect(gain).connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + 0.3)
  } catch {
    // audio not allowed
  }
}

export const canAskNotifications = () => 'Notification' in window && Notification.permission === 'default'

// Promise form, or the old callback form (old Safari)
export function askNotifications() {
  try {
    if (!canAskNotifications()) return
    const r = Notification.requestPermission(() => {}) as Promise<NotificationPermission> | undefined
    void r?.catch?.(() => {})
  } catch {
    // not allowed
  }
}

export function notifyReminder(action: 'stand' | 'sit', minutes: number) {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return
    const n =
      action === 'stand'
        ? new Notification('Time to stand up', { body: `Sitting for ${minutes} min. Time to stand up.` })
        : new Notification('Time to sit down', { body: `Standing for ${minutes} min. Time to sit down.` })
    n.onclick = () => {
      window.focus()
      n.close()
    }
  } catch {
    // some browsers refuse the constructor
  }
}

// "Not now": hides a reminder for SNOOZE_MIN minutes. Only in this browser (localStorage, per user), nothing is sent
// to the backend. If the reminder is still due when the time is up, it shows and alerts again.
export const SNOOZE_MIN = 10
export type Snooze = { action: 'stand' | 'sit'; until: number } // until: ms since the epoch

const snoozeKey = (userId: string) => `reminderSnooze:${userId}`

export function loadSnooze(userId: string | undefined): Snooze | null {
  if (!userId) return null
  try {
    const s = JSON.parse(localStorage.getItem(snoozeKey(userId)) ?? 'null')
    return s && (s.action === 'stand' || s.action === 'sit') && Number.isFinite(s.until) ? s : null
  } catch {
    return null
  }
}

export function saveSnooze(userId: string | undefined, snooze: Snooze | null) {
  if (!userId) return
  try {
    if (snooze) localStorage.setItem(snoozeKey(userId), JSON.stringify(snooze))
    else localStorage.removeItem(snoozeKey(userId))
  } catch {
    // not saved: the snooze still works until the page is reloaded
  }
}

export const isSnoozed = (snooze: Snooze | null, action: 'stand' | 'sit' | null, nowMs: number): boolean =>
  !!snooze && !!action && snooze.action === action && nowMs < snooze.until

// Sets the title prefix for the active reminder (null clears it); safe to call repeatedly.
export function setTitleAlert(action: 'stand' | 'sit' | null) {
  const bare = document.title.replace(/^\((Stand up|Sit down)\) /, '')
  document.title = action ? `(${action === 'stand' ? 'Stand up' : 'Sit down'}) ${bare}` : bare
}
