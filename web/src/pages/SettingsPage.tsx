import { useState } from 'react'
import { PageHeader } from '../components/PageHeader.tsx'
import { Section } from '../components/Section.tsx'
import { loadUser } from '../auth.ts'
import { canDetectLock, requestLockDetection, saveShareActivity, useShareActivity } from '../presence.ts'
import { loadTheme, setTheme, THEMES, type Theme } from '../theme.ts'

// Everyone sees this page
export function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" description="Your account and preferences." />
      <div className="grid max-w-xl gap-4">
        <AppearanceSettings />
        <ActivitySettings />
      </div>
    </>
  )
}

function ActivitySettings() {
  const userId = loadUser()?.user_id
  const on = useShareActivity(userId)
  return (
    <Section title="Activity sharing">
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 size-4"
          checked={on}
          disabled={!userId}
          onChange={(e) => saveShareActivity(userId, e.target.checked)}
        />
        <span>Let my admin see whether I am active in HeightHub</span>
      </label>
      {canDetectLock && on && <LockDetection />}
      <ul className="mt-3 list-disc pl-5 text-sm text-neutral-600">
        <li>Off by default. While it is off, nothing is sent.</li>
        <li>
          When on, HeightHub sends a short signal about every 30 seconds if you used the mouse, keyboard or scrolled
          in this tab. Only that it happened and when. Never which keys, any text, or where the pointer was.
        </li>
        <li>Input is only counted in this browser tab. When your desk moves, that counts as a sign you are there too.</li>
        <li>
          With "Detect screen lock" on, whether this computer's screen is locked is sent too, and after a few minutes
          your admin sees it as "Away".
        </li>
        <li>
          Your admin sees "Using the app", "App open, no input", "Away (screen locked or no input)" or "Uncertain" with a
          time. No history is kept, and nothing is saved to a database.
        </li>
        <li>Turning it off removes you from your admin's list right away. The choice is stored in this browser, for your account only.</li>
      </ul>
    </Section>
  )
}

// Chromium only. Without the permission, "locked" is simply never sent.
function LockDetection() {
  const [result, setResult] = useState<boolean | null>(null)
  return (
    <div className="mt-3 flex items-center gap-3 text-sm">
      <button
        type="button"
        className="btn"
        onClick={async () => {
          setResult(await requestLockDetection())
        }}
      >
        Detect screen lock
      </button>
      {result !== null && <span className="text-neutral-600">{result ? 'Allowed. Takes effect after a reload.' : 'Not allowed.'}</span>}
      <span className="text-neutral-600">Sends whether your screen is locked. After a few minutes your admin sees it as "Away".</span>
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
      <p className="mb-3 text-sm text-neutral-600">
        Theme. "System" follows your device's light or dark setting.
      </p>
      <div className="inline-flex rounded-lg border border-neutral-300 p-1">
        {THEMES.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            onClick={() => choose(value)}
            aria-pressed={theme === value}
            className={`rounded-md px-4 py-1.5 text-sm ${
              theme === value ? 'bg-neutral-900 text-white' : 'text-neutral-600 hover:bg-neutral-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
    </Section>
  )
}
