// Alerts for the stand-up reminder: transition check, notification, beep, tab title, sound setting.

const SOUND_KEY = 'reminderSound'
const TITLE_PREFIX = '(Stand up) '

// True only when a reminder appears (none before, one now), not on every poll.
export const reminderAppeared = (before: unknown, now: unknown): boolean => !before && !!now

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

// A short soft beep. Silent if the browser does not allow audio yet.
export function beep() {
  try {
    const ctx = new AudioContext()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    gain.gain.value = 0.1
    osc.frequency.value = 660
    osc.connect(gain).connect(ctx.destination)
    osc.onended = () => void ctx.close()
    osc.start()
    osc.stop(ctx.currentTime + 0.3)
  } catch {
    // audio not allowed
  }
}

export const canAskNotifications = () => 'Notification' in window && Notification.permission === 'default'

export function askNotifications() {
  if (canAskNotifications()) void Notification.requestPermission().catch(() => {})
}

export function notifyStand(minutes: number) {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return
    const n = new Notification('Time to stand up', { body: `Sitting for ${minutes} min. Click to raise your desk.` })
    n.onclick = () => {
      window.focus()
      n.close()
    }
  } catch {
    // some browsers refuse the constructor
  }
}

// Adds or removes the title prefix; safe to call repeatedly.
export function setTitleAlert(active: boolean) {
  const bare = document.title.startsWith(TITLE_PREFIX) ? document.title.slice(TITLE_PREFIX.length) : document.title
  document.title = active ? TITLE_PREFIX + bare : bare
}
