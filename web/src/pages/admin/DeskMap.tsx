import { useState } from 'react'
import { Link } from 'react-router'
import { Modal } from '../../components/Modal.tsx'
import { ago } from '../../format.ts'
import { PRESENCE_TEXT, STAND_MM, type Tile } from './deskMapData.ts'

// ===== The desk map: one tile per desk (admin Desks page) =====
// The page loads the data (one poller, see AdminDesksPage.tsx). This file only draws it.

const MIN_MM = 680 // the desk's range, same as backend/src/services/deskSimulatorClient.js
const MAX_MM = 1320

const cm = (mm: number) => (mm / 10).toFixed(1)

const height = (t: Tile) => (t.mm === null ? 'no height' : `${cm(t.mm)} cm ${t.standing ? 'standing' : 'sitting'}`)
const presenceText = (t: Tile) => (t.presence === 'free' ? null : PRESENCE_TEXT[t.presence])
const summary = (t: Tile) =>
  [t.name, t.person ?? 'Free', t.off ? 'off' : height(t), presenceText(t), t.error ? 'needs attention' : null].filter(Boolean).join(', ')

// The dot is neutral: blue is kept for Standing. Filled = at the desk, hollow = away or on a break.
function PresenceDot({ presence }: { presence: Tile['presence'] }) {
  if (presence === 'not sharing' || presence === 'unavailable' || presence === 'free') return null
  return <span className={`size-2 shrink-0 rounded-full ${presence === 'at desk' ? 'bg-neutral-900' : 'ring-[1.5px] ring-neutral-600 ring-inset'}`} aria-hidden />
}

function ErrorBadge() {
  return <span className="status status-attention">Needs attention</span>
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
        {tiles.length} {tiles.length === 1 ? 'desk' : 'desks'} · {atDesk} at desk · <span className={attention > 0 ? 'font-medium text-attention' : ''}>{attention} {attention === 1 ? 'needs' : 'need'} attention</span>
      </p>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-4">
        {tiles.map((t) => (
          <li key={t.key}>
            <button
              type="button"
              onClick={() => setOpenKey(t.key)}
              aria-label={summary(t)}
              className={`card flex w-full cursor-pointer flex-col gap-3 p-4 text-left transition-colors hover:border-neutral-400 motion-reduce:transition-none ${t.error ? 'tint-attention' : ''}`}
            >
              <span className="flex w-full items-start justify-between gap-3">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{t.name}</span>
                  <span className={`block truncate text-sm ${t.person ? 'text-neutral-600' : 'text-neutral-500'}`}>{t.person ?? 'Free'}</span>
                </span>
                {t.off ? <span className="status status-off">Off</span> : t.error && <ErrorBadge />}
              </span>
              <span className="flex items-center gap-3">
                {t.mm !== null && <Gauge mm={t.mm} standing={t.standing} />}
                <span>
                  <span className="whitespace-nowrap">
                    <span className="text-3xl font-semibold tracking-tight tabular-nums">{t.mm === null ? '—' : cm(t.mm)}</span>
                    {t.mm !== null && <span className="ml-1 text-sm text-neutral-500">cm</span>}
                  </span>
                  {t.mm !== null && <span className={`block text-sm ${t.standing ? 'text-blue-600 dark:text-blue-400' : 'text-neutral-600'}`}>{t.standing ? 'Standing' : 'Sitting'}</span>}
                </span>
              </span>
              <span className="flex w-full items-center gap-1.5 text-xs text-neutral-600">
                <PresenceDot presence={t.presence} />
                {presenceText(t)}
                <span className="ml-auto tabular-nums">{t.presence === 'unavailable' ? '' : t.movedMinAgo === null ? 'No data' : `moved ${ago(t.movedMinAgo)}`}</span>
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
            <dd className="tabular-nums">{open.mm === null ? 'No data' : `${cm(open.mm)} cm, ${open.standing ? 'standing' : 'sitting'}`}</dd>
            <dt className="text-neutral-600">Presence</dt>
            <dd>{presenceText(open) ?? '—'}</dd>
            <dt className="text-neutral-600">Status</dt>
            <dd>{open.off ? <span className="status status-off">Off</span> : open.error ? <><ErrorBadge /> Unfixed error</> : 'OK'}</dd>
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
