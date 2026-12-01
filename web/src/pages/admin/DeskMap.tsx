import { useState } from 'react'
import { Link } from 'react-router'
import { Modal } from '../../components/Modal.tsx'
import type { Presence, Tile } from './deskMapData.ts'

// ===== The desk map: one rounded tile per desk (admin Desks page) =====
// The page loads the data (one poller, see AdminDesksPage.tsx). This file only draws it.

const MIN_MM = 680 // the desk's range, same as backend/src/services/deskSimulatorClient.js
const MAX_MM = 1320
const STAND_MM = 900 // same as HEALTH_THRESHOLD_MM in backend/src/services/healthLogic.js

const PRESENCE_TEXT: Record<Presence, string> = { 'at desk': 'At desk', away: 'Away', unknown: 'Unknown' }
const cm = (mm: number) => (mm / 10).toFixed(1)

const summary = (t: Tile) =>
  `${t.name}, ${t.person ?? 'Free'}, ${cm(t.mm)} cm ${t.standing ? 'standing' : 'sitting'}, ${PRESENCE_TEXT[t.presence]}${t.error ? ', needs attention' : ''}`

function StatusPill({ tile }: { tile: Tile }) {
  const cls = tile.error ? 'bg-amber-100 text-amber-800' : 'bg-emerald-50 text-emerald-700'
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${cls}`}>{tile.error ? 'Needs attention' : 'OK'}</span>
}

function PresenceLine({ tile }: { tile: Tile }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={`size-2 shrink-0 rounded-full ${tile.presence === 'at desk' ? 'bg-emerald-500' : 'bg-neutral-300'}`} aria-hidden />
      {PRESENCE_TEXT[tile.presence]}
      {tile.movedMinAgo !== null && <span className="tabular-nums"> · moved {tile.movedMinAgo} min ago</span>}
    </span>
  )
}

// A small desk seen from the front. The tabletop moves between the sitting and the standing end of the range.
function DeskGlyph({ mm, standing }: { mm: number; standing: boolean }) {
  const top = 6 + (1 - (mm - MIN_MM) / (MAX_MM - MIN_MM)) * 56 // tabletop y: 6 (highest) to 62 (lowest)
  const standY = 6 + (1 - (STAND_MM - MIN_MM) / (MAX_MM - MIN_MM)) * 56
  return (
    <svg width="56" height="72" viewBox="0 0 56 72" aria-hidden className="shrink-0">
      <rect x="0" y="0" width="56" height={standY} rx="4" className="fill-blue-600/10" />
      <g
        style={{ transform: `translateY(${top}px)` }}
        strokeWidth="3"
        className="stroke-neutral-300 transition-transform duration-700 ease-out motion-reduce:transition-none"
      >
        {/* legs start at the tabletop and run past the floor; the svg clips them there */}
        <line x1="10" y1="2" x2="10" y2="80" />
        <line x1="46" y1="2" x2="46" y2="80" />
      </g>
      <rect
        x="2"
        y="0"
        width="52"
        height="4"
        rx="2"
        style={{ transform: `translateY(${top}px)` }}
        className={`transition-transform duration-700 ease-out motion-reduce:transition-none ${standing ? 'fill-blue-600' : 'fill-neutral-700'}`}
      />
    </svg>
  )
}

export function DeskMapSkeleton() {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4" aria-hidden>
      {[0, 1, 2].map((i) => (
        <div key={i} className="card min-h-[152px] animate-pulse rounded-2xl motion-reduce:animate-none sm:min-h-[184px]" />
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

  const figures: [string, number, string][] = [
    ['Desks', tiles.length, ''],
    ['At desk', atDesk, ''],
    ['Need attention', attention, attention > 0 ? 'text-amber-700' : ''],
  ]

  return (
    <>
      <dl className="mb-5 flex gap-8">
        {figures.map(([label, n, color]) => (
          <div key={label}>
            <dd className={`order-first text-2xl font-semibold tabular-nums ${color}`}>{n}</dd>
            <dt className="text-xs text-neutral-600">{label}</dt>
          </div>
        ))}
      </dl>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4">
        {tiles.map((t) => (
          <li key={t.key}>
            <button
              type="button"
              onClick={() => setOpenKey(t.key)}
              aria-label={summary(t)}
              className="card flex min-h-[152px] w-full cursor-pointer flex-col rounded-2xl p-4 text-left shadow-sm transition-shadow hover:shadow-md motion-reduce:transition-none sm:min-h-[184px] sm:p-5"
            >
              <span className="flex w-full items-center justify-between gap-3">
                <span className="truncate text-sm font-medium text-neutral-600">{t.name}</span>
                <StatusPill tile={t} />
              </span>
              <span className={`mt-1 w-full truncate text-base ${t.person ? 'font-semibold' : 'font-normal text-neutral-500'}`}>
                {t.person ?? 'Free'}
              </span>
              <span className="mt-auto flex w-full items-end justify-between gap-3 pt-3">
                <span>
                  <span className="whitespace-nowrap">
                    <span className="text-4xl font-semibold tracking-tight tabular-nums">{cm(t.mm)}</span>
                    <span className="ml-1 text-sm text-neutral-500">cm</span>
                  </span>
                  <span className="block text-sm whitespace-nowrap text-neutral-600">{t.standing ? 'Standing' : 'Sitting'}</span>
                </span>
                <DeskGlyph mm={t.mm} standing={t.standing} />
              </span>
              <span className="mt-4 w-full border-neutral-200 text-xs text-neutral-600 sm:border-t sm:pt-3">
                <PresenceLine tile={t} />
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
