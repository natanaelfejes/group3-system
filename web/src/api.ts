// What GET /api/desks/:id returns (the desk simulator's data, passed on by the backend).
export type DeskData = {
  id: string
  config: { name: string; manufacturer: string }
  state: {
    position_mm: number
    speed_mms: number
    status: string
  }
  usage: { activationsCounter: number; sitStandCounter: number }
  // newest first
  lastErrors?: { time_s: number; errorCode: number; fixed?: boolean }[]
  // switched off by maintenance
  poweredOff?: boolean
}

async function get<T>(path: string): Promise<T> {
  const response = await fetch(path)
  if (!response.ok) throw new Error(`${path} answered ${response.status}`)
  return response.json()
}

// A desk can power off between the id list and its own request, so desks that fail to load are left out.
export async function getDesks(): Promise<DeskData[]> {
  const ids = await get<string[]>('/api/desks')
  const results = await Promise.allSettled(ids.map(getDesk))
  const desks = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
  if (ids.length > 0 && desks.length === 0) throw new Error('No desk could be loaded')
  return desks
}

export function getDesk(id: string): Promise<DeskData> {
  return get(`/api/desks/${encodeURIComponent(id)}`)
}

// The simulator reports status "Normal" or "Collision"; DeskStateTag styles Offline, Ok and Error.
// It keeps reporting a collision after the errors are fixed, so Error needs an open (unfixed) error.
export const openErrors = ({ lastErrors }: DeskData) => (lastErrors ?? []).filter((error) => !error.fixed)

export function deskStatus(desk: DeskData): string {
  if (desk.poweredOff) return 'Offline'
  return desk.state.status === 'Normal' || openErrors(desk).length === 0 ? 'Ok' : 'Error'
}

async function send(method: string, path: string, body: unknown) {
  const response = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!response.ok) throw Object.assign(new Error(`${path} answered ${response.status}`), { status: response.status })
}

// Maintenance: marks the given errors (the ones the page showed) as fixed.
export const markErrorsFixed = (id: string, errors: { time_s: number; errorCode: number }[]) =>
  send('POST', `/api/desks/${encodeURIComponent(id)}/errors/fixed`, errors)

// Maintenance: switches the desk off or on. While off, moving it answers 409.
export const setDeskPower = (id: string, on: boolean) => send('PUT', `/api/desks/${encodeURIComponent(id)}/power`, { on })
