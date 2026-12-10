import type { Preset, Routine } from '../types.ts'
import { request } from './users.ts'

// The logged-in user's own presets and routines (backend/src/routes/presetsRoutines.js)
export type PresetInput = Pick<Preset, 'position_name' | 'value'>
export type RoutineInput = Pick<Routine, 'routine_name' | 'sit_minutes' | 'stand_minutes' | 'sitting_preset_id' | 'standing_preset_id'>

export const getPresets = () => request<Preset[]>('/api/presets')
export const savePreset = (body: Partial<PresetInput>, id?: string) =>
  id ? request<Preset>(`/api/presets/${encodeURIComponent(id)}`, 'PATCH', body) : request<Preset>('/api/presets', 'POST', body)
export const deletePreset = (id: string) => request<void>(`/api/presets/${encodeURIComponent(id)}`, 'DELETE')

export const getRoutines = () => request<Routine[]>('/api/routines')
export const saveRoutine = (body: Partial<RoutineInput>, id?: string) =>
  id ? request<Routine>(`/api/routines/${encodeURIComponent(id)}`, 'PATCH', body) : request<Routine>('/api/routines', 'POST', body)
export const deleteRoutine = (id: string) => request<void>(`/api/routines/${encodeURIComponent(id)}`, 'DELETE')
export const setRoutineActive = (id: string, on: boolean) =>
  request<Routine>(`/api/routines/${encodeURIComponent(id)}/${on ? 'activate' : 'deactivate'}`, 'POST')
