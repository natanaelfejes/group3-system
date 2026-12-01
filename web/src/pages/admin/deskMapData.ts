import type { DeskData } from '../../api.ts'

// The data side of the desk map: types and the mapping from the API answers to tiles.

export const STAND_MM = 900 // same as HEALTH_THRESHOLD_MM in backend/src/services/healthLogic.js

export type DbDesk = { desk_id: string; manufacturer: string; user_id: string | null; mac_address: string | null }
export type DbUser = { user_id: string; name: string }
// One row of GET /api/health/activity: a desk and when it last moved. Personal data, so it is only served when
// ENABLE_USER_ADMIN_API=1 (404 otherwise).
export type DeskActivity = { deskId: string; manufacturer: string; lastMovedMinutesAgo: number | null }
// One row of GET /api/presence (people who share activity only): `desk` is the backend's at-desk signal and
// `deskId` the MAC of the desk assigned to that person (desks.user_id), or null
export type PresenceRow = { name: string; desk: 'at_desk' | 'away' | 'break'; deskId: string | null }
// 'free' = nobody assigned (no presence line), 'not sharing' = assigned, but no presence row,
// 'unavailable' = /api/presence failed, so we do not know (must not look like an opt-out)
export type Presence = 'at desk' | 'on a break' | 'away' | 'not sharing' | 'unavailable' | 'free'

// The one wording of presence, used by the desk map and the user table
export const PRESENCE_TEXT: Record<Exclude<Presence, 'free'>, string> = { 'at desk': 'At desk', 'on a break': 'On a break', away: 'Away', 'not sharing': 'Not sharing', unavailable: 'Activity not available' }
const FROM_DESK = { at_desk: 'at desk', break: 'on a break', away: 'away' } as const
export const presenceFromDesk = (desk: PresenceRow['desk']): Exclude<Presence, 'free' | 'not sharing' | 'unavailable'> => FROM_DESK[desk] ?? 'away'

export type Tile = {
  key: string
  name: string
  person: string | null
  mm: number | null // null: the desk did not answer
  standing: boolean
  error: boolean
  off: boolean // the desk did not answer, or has no address
  presence: Presence
  movedMinAgo: number | null
}

// One tile per desk in the database, plus any desk the simulator lists that the database does not know.
// `live` holds the desks that answered this round; a desk missing from it is Off.
export function buildTiles(live: Map<string, DeskData>, simulatorIds: string[], dbDesks: DbDesk[], users: DbUser[], presence: PresenceRow[] | null, activity: DeskActivity[]): Tile[] {
  const low = (s: string) => s.toLowerCase()
  const rows: { key: string; mac: string | null; db: DbDesk | null }[] = dbDesks.map((db) => ({ key: db.desk_id, mac: db.mac_address, db }))
  const known = new Set(rows.flatMap((r) => (r.mac ? [low(r.mac)] : [])))
  for (const id of simulatorIds) if (!known.has(low(id))) rows.push({ key: id, mac: id, db: null })
  return rows.map(({ key, mac, db }) => {
    const desk = mac ? live.get(low(mac)) : undefined
    const person = users.find((u) => u.user_id === db?.user_id)?.name ?? null
    const row = mac ? presence?.find((p) => p.deskId && low(p.deskId) === low(mac)) : undefined
    const mm = desk?.state.position_mm ?? null
    return {
      key,
      name: desk?.config.name || `${desk?.config.manufacturer ?? db?.manufacturer ?? 'Desk'} ${(mac ?? key).slice(-5)}`,
      person,
      mm,
      standing: mm !== null && mm >= STAND_MM,
      error: desk?.lastErrors?.some((e) => !e.fixed) ?? false,
      off: !desk,
      presence: !person ? 'free' : !presence ? 'unavailable' : row ? presenceFromDesk(row.desk) : 'not sharing',
      // only people who share: opting out hides the desk's movement too
      movedMinAgo: row && mac ? (activity.find((a) => low(a.deskId) === low(mac))?.lastMovedMinutesAgo ?? null) : null,
    }
  })
}
