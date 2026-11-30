// What GET /api/desks/:id returns (the desk simulator's data, passed on by the backend).
export type DeskData = {
  id: string
  config: { name: string; manufacturer: string }
  state: {
    position_mm: number
    speed_mms: number
    status: string
    isPositionLost: boolean
    isOverloadProtectionUp: boolean
    isOverloadProtectionDown: boolean
    isAntiCollision: boolean
  }
  usage: { activationsCounter: number; sitStandCounter: number }
  lastErrors?: { time_s: number; errorCode: number }[]
}

async function get<T>(path: string): Promise<T> {
  const response = await fetch(path)
  if (!response.ok) throw new Error(`${path} answered ${response.status}`)
  return response.json()
}

export async function getDesks(): Promise<DeskData[]> {
  const ids = await get<string[]>('/api/desks')
  return Promise.all(ids.map(getDesk))
}

export function getDesk(id: string): Promise<DeskData> {
  return get(`/api/desks/${encodeURIComponent(id)}`)
}

// The labels DeskStateTag knows
export function deskStatus({ state }: DeskData): string {
  if (state.status !== 'Normal') return 'Error'
  const needsAttention =
    state.isPositionLost || state.isOverloadProtectionUp || state.isOverloadProtectionDown || state.isAntiCollision
  return needsAttention ? 'Needs attention' : 'Ok'
}
