// The tables from our database, written as TypeScript types.
// The field names are exactly the same as the column names, so data from the backend fits without renaming anything.
// uuid and timestamptz (dates) come in as plain strings, and a column that can be NULL gets "| null".

export type Role = 'admin' | 'worker' | 'maintenance_worker'

// The users table. user_id is the same id that Supabase Auth gives the user when they sign up.
export type User = {
  user_id: string
  name: string
  email: string
  role: Role
  created_at: string
}

// The desks table.
export type Desk = {
  desk_id: string
  user_id: string | null
  manufacturer: string
  // in cm
  last_height: number | null
}

// The presets table.
export type Preset = {
  preset_id: string
  user_id: string
  position_name: string
  // The height in cm, within PRESET_HEIGHT below.
  value: number
}

// The lowest and highest height a preset can have: the desk range (680-1320 mm), checked by the backend. The database allows 50-160.
export const PRESET_HEIGHT = { min: 68, max: 132 }

// The routines table.
export type Routine = {
  routine_id: string
  user_id: string
  routine_name: string
  sit_minutes: number
  stand_minutes: number
  sitting_preset_id: string | null
  standing_preset_id: string | null
  is_active: boolean
  created_at: string
}

// The health table.
export type HealthRecord = {
  health_id: string
  user_id: string
  position: 'sitting' | 'standing'
  recorded_at: string
}

// The answer of GET /api/health/:userId (see docs/health-logic.md). It only knows the desk height and when the
// desk last moved, so "sitting" means "the desk is at sitting height", not that a person is there.
export type HealthStatus = {
  userId: string
  position: 'sitting' | 'standing' | null
  since: string | null
  minutesInPosition: number | null
  reminder: { action: 'stand' | 'sit'; limitMinutes: number; minutesInPosition: number; source: 'routine' | 'adaptive' | 'personal' | 'default' } | null
  // sit limit while sitting (countdown), else null
  limitMinutes: number | null
  // minutes since the position changed or the last break (what the reminder counts)
  atDeskMinutes: number | null
  today: { sittingMinutes: number; standingMinutes: number }
  // The desk's id (MAC address) and the height in mm for "Stand now"
  deskId: string | null
  standHeightMm: number
  lastMovedAt: string | null
  lastMovedMinutesAgo: number | null
}

// The errors table.
export type DeskError = {
  error_id: string
  desk_id: string
  description: string
  created_at: string
}

// GET /api/stats/:userId?days=7|28
export type StatsDay = { day: string; sittingMin: number; standingMin: number; transitions: number; goalMet: boolean }
export type Stats = {
  goalMin: number
  days: StatsDay[]
  streak: number
  recommendation: { goalMin: number; sitBoutMin: number; baselineMin: number | null; reason: string }
  rhythm: { hour: number; p: number }[]
  adaptive: { bestMin: number } | null
}

// GET /api/heights/:userId
export type Heights = {
  sit: { mm: number; n: number } | null
  stand: { mm: number; n: number } | null
  previousMm: number | null
}
