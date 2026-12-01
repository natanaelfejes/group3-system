import { useState } from 'react'
import { Link } from 'react-router'
import { Modal } from '../../components/Modal.tsx'
import { STAND_MM, type Presence, type Tile } from './deskMapData.ts'

// ===== The desk map: one tile per desk (admin Desks page) =====
// The page loads the data (one poller, see AdminDesksPage.tsx). This file only draws it.

const MIN_MM = 680 // the desk's range, same as backend/src/services/deskSimulatorClient.js
const MAX_MM = 1320

const PRESENCE_TEXT: Record<Presence, string> = { 'at desk': 'At desk', 'on a break': 'On a break', away: 'Away', unknown: 'Unknown' }
const cm = (mm: number) => (mm / 10).toFixed(1)

const summary = (t: Tile) =>
  `${t.name}, ${t.person ?? 'Free'}, ${cm(t.mm)} cm ${t.standing ? 'standing' : 'sitting'}, ${PRESENCE_TEXT[t.presence]}${t.error ? ', needs attention' : ''}`

// Same monochrome look as the "Needs attention" tag in maintenance/components/DeskStateTag.tsx, on theme tokens for dark mode.
function ErrorBadge() {
  return (
    <span className="shrink-0 rounded-full border border-neutral-900 bg-white px-2 py-0.5 text-xs font-medium text-neutral-900">
      Needs attention
    </span>
  )
}

// Hairline gauge over the desk's range; the tick marks the standing threshold.
function Gauge({ mm, standing }: { mm: number; standing: boolean }) {
  const pct = (v: number) => Math.min(100, Math.max(0, ((v - MIN_MM) / (MAX_MM - MIN_MM)) * 100))
  return (
    <span
      role="img"
      aria-label={`Height ${cm(mm)} cm on a ${MIN_MM / 10} to ${MAX_MM / 10} cm scale`}
      className="relative h-14 w-2 shrink-0"
    >
      <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-neutral-200" />
      <span className="absolute left-0 h-px w-2 bg-neutral-400" style={{ bottom: `${pct(STAND_MM)}%` }} />
      <span
        className={`absolute left-1/2 size-2 -translate-x-1/2 translate-y-1/2 rounded-full transition-[bottom] duration-700 motion-reduce:transition-none ${standing ? 'bg-blue-600' : 'bg-neutral-700'}`}
        style={{ bottom: `${pct(mm)}%` }}
      />
    </span>
  )
}

export function DeskMapSkeleton() {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4" aria-hidden>
      {[0, 1, 2].map((i) => (
        <div key={i} className="card min-h-[152px] animate-pulse motion-reduce:animate-none sm:min-h-[184px]" />
      ))}
    </div>
  )
}

export function DeskMap({ tiles }: { tiles: Tile[] }) {
  const [openKey, setOpenKey] = useState<string | null>(null)
  const open = tiles.find((t) => t.key === openKey)
  const atDesk = tiles.filter((t) => t.presence === 'at desk').length
  const attention = tiles.filter((t) => t.error).length

  if (tiles.length === 0) return <p className="text-sm text-neutral-600">No desks yet.</p>

  return (
    <>
      <p className="mb-4 text-sm text-neutral-600" aria-live="polite">
        {tiles.length} {tiles.length === 1 ? 'desk' : 'desks'} · {atDesk} at desk · {attention} need attention
      </p>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-4">
        {tiles.map((t) => (
          <li key={t.key}>
            <button
              type="button"
              onClick={() => setOpenKey(t.key)}
              aria-label={summary(t)}
              className="card flex w-full cursor-pointer flex-col gap-3 p-4 text-left transition-colors hover:border-neutral-400 motion-reduce:transition-none"
            >
              <span className="flex w-full items-start justify-between gap-3">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{t.name}</span>
                  <span className={`block truncate text-sm ${t.person ? 'text-neutral-600' : 'text-neutral-500'}`}>{t.person ?? 'Free'}</span>
                </span>
                {t.error && <ErrorBadge />}
              </span>
              <span className="flex items-center gap-3">
                <Gauge mm={t.mm} standing={t.standing} />
                <span>
                  <span className="whitespace-nowrap">
                    <span className="text-3xl font-semibold tracking-tight tabular-nums">{cm(t.mm)}</span>
                    <span className="ml-1 text-sm text-neutral-500">cm</span>
                  </span>
                  <span className={`block text-sm ${t.standing ? 'text-blue-600' : 'text-neutral-600'}`}>{t.standing ? 'Standing' : 'Sitting'}</span>
                </span>
              </span>
              <span className="flex w-full items-center gap-1.5 text-xs text-neutral-600">
                <span className={`size-2 shrink-0 rounded-full ${t.presence === 'at desk' ? 'bg-blue-600' : 'bg-neutral-300'}`} aria-hidden />
                {PRESENCE_TEXT[t.presence]}
                {t.movedMinAgo !== null && <span className="ml-auto tabular-nums">moved {t.movedMinAgo} min ago</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {open && (
        <Modal title={open.name} onClose={() => setOpenKey(null)}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
            <dt className="text-neutral-600">Assigned to</dt>
            <dd>{open.person ?? 'Free'}</dd>
            <dt className="text-neutral-600">Height</dt>
            <dd className="tabular-nums">{cm(open.mm)} cm, {open.standing ? 'standing' : 'sitting'}</dd>
            <dt className="text-neutral-600">Presence</dt>
            <dd>{PRESENCE_TEXT[open.presence]}</dd>
            <dt className="text-neutral-600">Status</dt>
            <dd>{open.error ? 'Needs attention (unfixed error)' : 'OK'}</dd>
          </dl>
          <div className="mt-6 flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => setOpenKey(null)}>Close</button>
            <Link to="/users" className="btn-primary">{open.person ? 'Reassign on Users page' : 'Assign on Users page'}</Link>
          </div>
        </Modal>
      )}
    </>
  )
}
