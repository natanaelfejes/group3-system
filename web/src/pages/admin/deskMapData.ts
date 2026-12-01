import type { DeskData } from '../../api.ts'

// The data side of the desk map: types and the mapping from the API answers to tiles.

const STAND_MM = 900 // same as HEALTH_THRESHOLD_MM in backend/src/services/healthLogic.js

export type DbDesk = { desk_id: string; manufacturer: string; user_id: string | null; mac_address: string | null }
export type DbUser = { user_id: string; name: string }
// One row of GET /api/health/activity: a desk and when it last moved. Personal data, so it is only served when
// ENABLE_USER_ADMIN_API=1 (404 otherwise).
export type DeskActivity = { deskId: string; manufacturer: string; lastMovedMinutesAgo: number | null }
// One row of GET /api/presence (people who share activity only)
export type PresenceRow = { name: string; state: 'active' | 'idle' | 'away' | 'uncertain' }
export type Presence = 'at desk' | 'away' | 'unknown'

// THE one place that turns a signal into "At desk / Away / Unknown". Swap the body when the proper at-desk
// signal arrives. Today: GET /api/presence matched by user name (names are not unique, so it is a best guess).
export function presenceOf(userName: string | null, rows: PresenceRow[]): Presence {
  const row = userName ? rows.find((r) => r.name === userName) : undefined
  if (!row || row.state === 'uncertain') return 'unknown'
  return row.state === 'away' ? 'away' : 'at desk'
}

export type Tile = {
  key: string
  name: string
  person: string | null
  mm: number
  standing: boolean
  error: boolean
  presence: Presence
  movedMinAgo: number | null
}

export function buildTiles(desks: DeskData[], dbDesks: DbDesk[], users: DbUser[], presence: PresenceRow[], activity: DeskActivity[]): Tile[] {
  return desks.map((desk) => {
    const row = dbDesks.find((d) => d.mac_address?.toLowerCase() === desk.id.toLowerCase())
    const person = users.find((u) => u.user_id === row?.user_id)?.name ?? null
    const mm = desk.state.position_mm
    return {
      key: desk.id,
      name: desk.config.name || `${desk.config.manufacturer} ${desk.id.slice(-5)}`,
      person,
      mm,
      standing: mm >= STAND_MM,
      error: desk.lastErrors?.some((e) => !e.fixed) ?? false,
      presence: presenceOf(person, presence),
      movedMinAgo: activity.find((a) => a.deskId.toLowerCase() === desk.id.toLowerCase())?.lastMovedMinutesAgo ?? null,
    }
  })
}
