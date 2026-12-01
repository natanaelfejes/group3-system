import { useState } from 'react'
import { Link } from 'react-router'
import { Modal } from '../../components/Modal.tsx'
import type { Presence, Tile } from './deskMapData.ts'

// ===== The desk map: one rounded tile per desk (admin Desks page) =====
// The page loads the data (one poller, see AdminDesksPage.tsx). This file only maps it to tiles.

const MIN_MM = 680 // the desk's range, same as backend/src/services/deskSimulatorClient.js
const MAX_MM = 1320

const PRESENCE_TEXT: Record<Presence, string> = { 'at desk': 'At desk', away: 'Away', unknown: 'Unknown' }
const cm = (mm: number) => (mm / 10).toFixed(1)

const summary = (t: Tile) =>
  `${t.name}, ${t.person ?? 'Free'}, ${cm(t.mm)} cm ${t.standing ? 'standing' : 'sitting'}, ${PRESENCE_TEXT[t.presence]}${t.error ? ', needs attention' : ''}`

// Amber for an error, green for at desk, grey otherwise (switched off is not reported by this version's API)
const dotClass = (t: Tile) => (t.error ? 'bg-amber-500' : t.presence === 'at desk' ? 'bg-emerald-500' : 'bg-neutral-300')

function Dot({ tile }: { tile: Tile }) {
  return <span className={`size-2 shrink-0 rounded-full ${dotClass(tile)}`} aria-hidden />
}

function HeightBar({ mm }: { mm: number }) {
  const pct = Math.min(100, Math.max(0, ((mm - MIN_MM) / (MAX_MM - MIN_MM)) * 100))
  return (
    <span className="relative h-full w-1.5 shrink-0 overflow-hidden rounded-full bg-neutral-200" aria-hidden>
      <span
        className="absolute inset-x-0 bottom-0 rounded-full bg-neutral-400 transition-[height] duration-700 ease-out motion-reduce:transition-none"
        style={{ height: `${pct}%` }}
      />
    </span>
  )
}

export function DeskMapSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6" aria-hidden>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-32 animate-pulse rounded-2xl border border-neutral-200 bg-white motion-reduce:animate-none" />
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
      <p className="text-sm text-neutral-600 tabular-nums">
        {tiles.length} {tiles.length === 1 ? 'desk' : 'desks'} · {atDesk} at desk · {attention} {attention === 1 ? 'needs' : 'need'} attention
      </p>
      <ul className="mt-2 mb-5 flex flex-wrap gap-x-5 gap-y-1 text-xs text-neutral-600" aria-label="Legend">
        {[
          ['bg-emerald-500', 'At desk'],
          ['bg-neutral-300', 'Away or unknown'],
          ['bg-amber-500', 'Needs attention'],
        ].map(([color, label]) => (
          <li key={label} className="flex items-center gap-1.5">
            <span className={`size-2 rounded-full ${color}`} aria-hidden />
            {label}
          </li>
        ))}
      </ul>
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
        {tiles.map((t) => (
          <li key={t.key}>
            <button
              type="button"
              onClick={() => setOpenKey(t.key)}
              aria-label={summary(t)}
              className="flex h-32 w-full cursor-pointer items-stretch gap-3 rounded-2xl border border-neutral-200 bg-white p-4 text-left shadow-sm transition-shadow hover:shadow-md motion-reduce:transition-none"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center gap-2">
                  <Dot tile={t} />
                  <span className="truncate text-sm font-medium">{t.name}</span>
                </span>
                <span className={`mt-1 truncate text-sm ${t.person ? '' : 'text-neutral-500'}`}>{t.person ?? 'Free'}</span>
                <span className="mt-auto text-xl font-semibold tabular-nums">
                  {cm(t.mm)} <span className="text-xs font-normal text-neutral-500">cm · {t.standing ? 'standing' : 'sitting'}</span>
                </span>
                <span className="mt-1 text-xs text-neutral-600">{t.error ? 'Needs attention' : PRESENCE_TEXT[t.presence]}</span>
              </span>
              <HeightBar mm={t.mm} />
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
            <dd className="flex items-center gap-2"><Dot tile={open} />{open.error ? 'Needs attention (unfixed error)' : 'OK'}</dd>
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
