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

// Sets the title prefix for the active reminder (null clears it); safe to call repeatedly.
export function setTitleAlert(action: 'stand' | 'sit' | null) {
  const bare = document.title.replace(/^\((Stand up|Sit down)\) /, '')
  document.title = action ? `(${action === 'stand' ? 'Stand up' : 'Sit down'}) ${bare}` : bare
}
