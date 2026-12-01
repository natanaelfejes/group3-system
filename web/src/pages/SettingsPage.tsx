import { useEffect, useRef, useState } from 'react'
import { PageHeader } from '../components/PageHeader.tsx'
import { Section } from '../components/Section.tsx'
import { loadUser } from '../auth.ts'
import { askLockDetection, canDetectLock, DESK_NOTICE, lockDetectionGranted, saveShareActivity, useShareActivity } from '../presence.ts'
import { loadTheme, setTheme, THEMES, type Theme } from '../theme.ts'

// Everyone sees this page
export function SettingsPage() {
  const dataAvailable = useDataAvailable(loadUser()?.user_id)
  return (
    <>
      <PageHeader title="Settings" description="Your account and preferences." />
      <div className="grid max-w-xl gap-4">
        <AppearanceSettings />
        <ActivitySettings dataAvailable={dataAvailable} />
        {dataAvailable && <YourData />}
      </div>
    </>
  )
}

// True when HEAD /export answers OK, i.e. the admin API is on and the user is real.
function useDataAvailable(userId: string | undefined) {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    if (!userId) return
    const controller = new AbortController()
    fetch(`/api/users/${encodeURIComponent(userId)}/export`, { method: 'HEAD', signal: controller.signal })
      .then((res) => setAvailable(res.ok))
      .catch(() => {})
    return () => controller.abort()
  }, [userId])
  return available
}

function ActivitySettings({ dataAvailable }: { dataAvailable: boolean }) {
  const userId = loadUser()?.user_id
  const on = useShareActivity(userId)
  return (
    <Section title="Activity sharing">
      <label className="mt-2 flex items-center justify-between gap-4">
        <span>
          <span className="block text-sm">Count time only at my desk</span>
          <span className="block text-sm text-neutral-600">{DESK_NOTICE}</span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          disabled={!userId}
          onClick={() => saveShareActivity(userId, !on)}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200 ease-soft disabled:opacity-50 ${on ? 'bg-blue-600' : 'bg-neutral-300'}`}
        >
          <span
            className={`absolute top-0.5 left-0.5 size-5 rounded-full bg-[white] shadow transition-transform duration-200 ease-soft ${on ? 'translate-x-5' : ''}`}
          />
        </button>
      </label>
      {canDetectLock && on && <LockDetection />}
      <details className="mt-4 text-sm text-neutral-600">
        <summary className="w-fit cursor-pointer rounded text-neutral-900 select-none">What is shared</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>On by default. Nothing is sent while it is off, and turning it off removes you right away. The choice is kept in this browser.</li>
          <li>
            Only that HeightHub is open, and with lock detection allowed, whether you are idle or the screen is locked.
            Never what you type or where you click.
          </li>
          <li>
            With "Allow lock detection" (a button, never asked by itself), a locked screen or 5 minutes without input counts
            as away. Without it, an open browser counts as at your desk. A closed laptop or browser counts as away after 2 minutes.
          </li>
          <li>Stored: only the start and end times of the periods you were at your desk.{dataAvailable && ' You can download or delete them under "Your data".'}</li>
        </ul>
      </details>
    </Section>
  )
}

// Chromium only. Without the permission, "locked" is never sent.
function LockDetection() {
  const [result, setResult] = useState<boolean | null>(null)
  useEffect(() => {
    lockDetectionGranted().then((granted) => granted && setResult(true))
  }, [])
  return (
    <div className="mt-4 flex items-center gap-3 border-t border-neutral-200 pt-4 text-sm">
      <button type="button" className="btn" onClick={async () => setResult(await askLockDetection())}>
        Allow lock detection
      </button>
      {result !== null && <span className="text-neutral-600">{result ? 'Allowed.' : 'Not allowed.'}</span>}
    </div>
  )
}

function AppearanceSettings() {
  const [theme, setThemeState] = useState<Theme>(loadTheme)

  function choose(newTheme: Theme) {
    setTheme(newTheme)
    setThemeState(newTheme)
  }

  return (
    <Section title="Appearance">
      <p className="mt-2 mb-3 text-sm text-neutral-600">"System" follows your device.</p>
      <div className="segmented">
        {THEMES.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            onClick={() => choose(value)}
            aria-pressed={theme === value}
          >
            {label}
          </button>
        ))}
      </div>
    </Section>
  )
}

// Only rendered when useDataAvailable is true.
function YourData() {
  const userId = loadUser()?.user_id
  const [armed, setArmed] = useState(false)
  const [message, setMessage] = useState<{ text: string; isError?: boolean } | null>(null)
  const timer = useRef<number>(undefined)
  const url = userId ? `/api/users/${encodeURIComponent(userId)}` : ''

  useEffect(() => () => window.clearTimeout(timer.current), [])

  async function download() {
    try {
      const res = await fetch(`${url}/export`)
      if (!res.ok) throw new Error()
      const link = document.createElement('a')
      link.href = URL.createObjectURL(await res.blob())
      link.download = 'heighthub-data.json'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000) // revoking at once can cancel the download in Safari and Firefox
      setMessage(null)
    } catch {
      setMessage({ text: 'Could not download your data.', isError: true })
    }
  }

  async function erase() {
    if (!armed) {
      setArmed(true)
      timer.current = window.setTimeout(() => setArmed(false), 5000)
      return
    }
    window.clearTimeout(timer.current)
    setArmed(false)
    try {
      const res = await fetch(`${url}/data`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: 'DELETE' }),
      })
      setMessage(res.ok ? { text: 'Your history is deleted.' } : { text: 'Could not delete your history.', isError: true })
    } catch {
      setMessage({ text: 'Could not delete your history.', isError: true })
    }
  }

  return (
    <Section title="Your data" className="fade-in">
      <p className="mb-3 text-sm text-neutral-600">Deletes your height history and reminder history. Your stats and adapted reminder start over. Presets, routines, account and desk stay.</p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn" onClick={download}>
          Download my data
        </button>
        <button type="button" className={armed ? 'btn-danger' : 'btn text-danger'} onClick={erase}>
          {armed ? "Delete, can't be undone" : 'Delete my history'}
        </button>
        {message && <span className={`text-sm ${message.isError ? 'text-danger' : 'text-neutral-600'}`} role="status">{message.text}</span>}
      </div>
    </Section>
  )
}
