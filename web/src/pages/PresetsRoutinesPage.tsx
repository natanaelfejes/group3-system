import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { PageHeader } from '../components/PageHeader.tsx'
import { Section } from '../components/Section.tsx'
import { PRESET_HEIGHT, type Preset, type Routine } from '../types.ts'
import { deletePreset, deleteRoutine, getPresets, getRoutines, savePreset, saveRoutine, setRoutineActive } from '../api/presetsRoutines.ts'

// Everyone sees this page, and each user manages their own presets and routines.
// The input names are the same as the column names in the database, so the form data is sent as it is.

const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')

// The form on the right: a new or an existing preset or routine
type Editing = { kind: 'preset'; row?: Preset } | { kind: 'routine'; row?: Routine }

// An edit sends only the fields that changed, so an older preset outside today's height range can still be renamed
// (the height input's min also allows that preset's own height)
function changedOnly<T extends object>(body: T, row?: object): Partial<T> {
  if (!row) return body
  const old = row as Record<string, unknown>
  return Object.fromEntries(Object.entries(body).filter(([key, value]) => old[key] !== value)) as Partial<T>
}
const isEmpty = (body: object) => Object.keys(body).length === 0

export function PresetsRoutinesPage() {
  const [presets, setPresets] = useState<Preset[]>([])
  const [routines, setRoutines] = useState<Routine[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<Editing>({ kind: 'routine' })

  async function load() {
    try {
      const [newPresets, newRoutines] = await Promise.all([getPresets(), getRoutines()])
      setPresets(newPresets)
      setRoutines(newRoutines)
    } catch (e) {
      setError(messageOf(e))
    }
  }

  useEffect(() => {
    // Initial load. setState runs after the await.
    // oxlint-disable-next-line react/set-state-in-effect
    load()
  }, [])

  // Runs one change, then reloads so the page shows what the backend has. True if it worked.
  async function change(action: () => Promise<unknown>) {
    setError('')
    setBusy(true)
    let ok = true
    try {
      await action()
    } catch (e) {
      setError(messageOf(e))
      ok = false
    }
    await load()
    setBusy(false)
    return ok
  }

  const presetName = (id: string | null) => presets.find((p) => p.preset_id === id)?.position_name ?? 'none'

  return (
    <>
      <PageHeader
        title="Presets & routines"
        description="Presets are saved to your profile, so they follow you to any desk."
      />

      {error && <p role="alert" className="mb-4 rounded-lg border tint-danger p-3 text-sm text-danger">{error}</p>}

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="grid gap-4">
          <Section
            title="My presets"
            action={<button type="button" className="btn" onClick={() => setEditing({ kind: 'preset' })}>+ New preset</button>}
          >
            {presets.length === 0 ? (
              <p className="text-sm text-neutral-500">No presets yet.</p>
            ) : (
              <ul className="mt-3 divide-y divide-neutral-200">
                {presets.map((p) => (
                  <Row key={p.preset_id} title={p.position_name} detail={`${p.value} cm`}>
                    <button type="button" className="btn" disabled={busy} onClick={() => setEditing({ kind: 'preset', row: p })}>Edit</button>
                    <button type="button" className="btn" disabled={busy} onClick={() => change(() => deletePreset(p.preset_id))}>Delete</button>
                  </Row>
                ))}
              </ul>
            )}
          </Section>

          <Section
            title="My routines"
            action={<button type="button" className="btn" onClick={() => setEditing({ kind: 'routine' })}>+ New routine</button>}
          >
            {routines.length === 0 ? (
              <p className="text-sm text-neutral-500">No routines yet.</p>
            ) : (
              <ul className="mt-3 divide-y divide-neutral-200">
                {routines.map((r) => (
                  <Row
                    key={r.routine_id}
                    title={`${r.routine_name}${r.is_active ? ' (on)' : ''}`}
                    detail={`Sit ${r.sit_minutes} min at ${presetName(r.sitting_preset_id)}, stand ${r.stand_minutes} min at ${presetName(r.standing_preset_id)}`}
                  >
                    <button type="button" className="btn" disabled={busy} onClick={() => change(() => setRoutineActive(r.routine_id, !r.is_active))}>
                      {r.is_active ? 'Turn off' : 'Turn on'}
                    </button>
                    <button type="button" className="btn" disabled={busy} onClick={() => setEditing({ kind: 'routine', row: r })}>Edit</button>
                    <button type="button" className="btn" disabled={busy} onClick={() => change(() => deleteRoutine(r.routine_id))}>Delete</button>
                  </Row>
                ))}
              </ul>
            )}
          </Section>
        </div>

        {/* key: a new row (or switching to "new") starts the form fresh */}
        {editing.kind === 'preset' ? (
          <PresetForm
            key={editing.row?.preset_id ?? 'new-preset'}
            row={editing.row}
            busy={busy}
            onSave={async (body) => {
              const changes = changedOnly(body, editing.row)
              if (isEmpty(changes) || (await change(() => savePreset(changes, editing.row?.preset_id)))) setEditing({ kind: 'preset' })
            }}
          />
        ) : (
          <RoutineForm
            key={editing.row?.routine_id ?? 'new-routine'}
            row={editing.row}
            presets={presets}
            busy={busy}
            onSave={async (body, turnOn) => {
              const changes = changedOnly(body, editing.row)
              const saved = isEmpty(changes) || (await change(async () => {
                const row = await saveRoutine(changes, editing.row?.routine_id)
                if (turnOn) await setRoutineActive(row.routine_id, true)
              }))
              if (saved) setEditing({ kind: 'routine' })
            }}
          />
        )}
      </div>
    </>
  )
}

function Row({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2.5">
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs text-neutral-500">{detail}</p>
      </div>
      <div className="flex gap-2">{children}</div>
    </li>
  )
}

// The form's fields by name
const fieldsOf = (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault()
  const data = new FormData(event.currentTarget)
  return (name: string) => String(data.get(name) ?? '')
}

function PresetForm({ row, busy, onSave }: { row?: Preset; busy: boolean; onSave: (body: { position_name: string; value: number }) => void }) {
  function submit(event: FormEvent<HTMLFormElement>) {
    const field = fieldsOf(event)
    onSave({ position_name: field('position_name'), value: Number(field('value')) })
  }
  return (
    <Section title={row ? 'Edit preset' : 'New preset'}>
      <form onSubmit={submit} className="grid gap-4">
        <p className="text-sm text-neutral-600">A preset is a desk height you can go back to with one click.</p>
        <div>
          <label htmlFor="position_name" className="label">Name</label>
          <input id="position_name" name="position_name" required maxLength={100} defaultValue={row?.position_name} className="input" placeholder="e.g. Focus stand" />
        </div>
        <div>
          <label htmlFor="value" className="label">Height (cm)</label>
          <input
            id="value"
            name="value"
            type="number"
            required
            min={Math.min(PRESET_HEIGHT.min, row?.value ?? PRESET_HEIGHT.min)}
            max={PRESET_HEIGHT.max}
            defaultValue={row?.value}
            className="input"
            placeholder={`${PRESET_HEIGHT.min}-${PRESET_HEIGHT.max}`}
          />
        </div>
        <FormButtons saveLabel="Save preset" busy={busy} />
      </form>
    </Section>
  )
}

type RoutineBody = Required<Parameters<typeof saveRoutine>[0]>

function RoutineForm({ row, presets, busy, onSave }: { row?: Routine; presets: Preset[]; busy: boolean; onSave: (body: RoutineBody, turnOn: boolean) => void }) {
  function submit(event: FormEvent<HTMLFormElement>) {
    const field = fieldsOf(event)
    onSave(
      {
        routine_name: field('routine_name'),
        sit_minutes: Number(field('sit_minutes')),
        stand_minutes: Number(field('stand_minutes')),
        sitting_preset_id: field('sitting_preset_id') || null,
        standing_preset_id: field('standing_preset_id') || null,
      },
      field('is_active') === 'on',
    )
  }
  const options = presets.map((p) => <option key={p.preset_id} value={p.preset_id}>{p.position_name} ({p.value} cm)</option>)
  return (
    <Section title={row ? 'Edit routine' : 'New routine'}>
      <form onSubmit={submit} className="grid gap-4">
        <p className="text-sm text-neutral-600">A routine moves your desk between sitting and standing automatically.</p>
        <div>
          <label htmlFor="routine_name" className="label">Name</label>
          <input id="routine_name" name="routine_name" required maxLength={100} defaultValue={row?.routine_name} className="input" placeholder="e.g. Morning routine" />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="sit_minutes" className="label">Sit for (min)</label>
            <input id="sit_minutes" name="sit_minutes" type="number" required min={1} max={1440} defaultValue={row?.sit_minutes} className="input" placeholder="45" />
          </div>
          <div>
            <label htmlFor="stand_minutes" className="label">Stand for (min)</label>
            <input id="stand_minutes" name="stand_minutes" type="number" required min={1} max={1440} defaultValue={row?.stand_minutes} className="input" placeholder="15" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="sitting_preset_id" className="label">Sitting preset</label>
            <select id="sitting_preset_id" name="sitting_preset_id" defaultValue={row?.sitting_preset_id ?? ''} className="input">
              <option value="">None</option>
              {options}
            </select>
          </div>
          <div>
            <label htmlFor="standing_preset_id" className="label">Standing preset</label>
            <select id="standing_preset_id" name="standing_preset_id" defaultValue={row?.standing_preset_id ?? ''} className="input">
              <option value="">None</option>
              {options}
            </select>
          </div>
        </div>
        {!row && (
          <label className="flex items-center gap-2 text-sm">
            <input name="is_active" type="checkbox" className="size-4 accent-blue-600" />
            Turn on right away
          </label>
        )}
        <FormButtons saveLabel="Save routine" busy={busy} />
      </form>
    </Section>
  )
}

function FormButtons({ saveLabel, busy }: { saveLabel: string; busy: boolean }) {
  return (
    <div className="flex justify-end gap-2">
      <button type="reset" className="btn">Cancel</button>
      <button type="submit" className="btn-primary" disabled={busy}>{saveLabel}</button>
    </div>
  )
}
