// Everything about logging in is in this file.
import type { Role, User } from './types.ts'

export type { Role, User }

// The roles, already named after the columns in db
export const ROLES: readonly Role[] = ['admin', 'worker', 'maintenance_worker']

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  worker: 'Office worker',
  maintenance_worker: 'Maintenance',
}

export function isRole(value: unknown): value is Role {
  return ROLES.includes(value as Role)
}

// The login itself happens on the backend (Supabase + Google) and the session lives in a cookie.
// The browser just follows the redirects: /api/auth/google -> Google -> /api/auth/callback -> back to the app.
export function startGoogleLogin() {
  window.location.href = '/api/auth/google'
}

// Asks the backend who is logged in (from the session cookie). Returns null if nobody is.
// It has to return the users table row (user_id, name, email, role, created_at).
export async function fetchCurrentUser(): Promise<User | null> {
  const response = await fetch('/api/auth/me')
  if (response.status === 401 || response.status === 403) return null
  if (!response.ok) throw new Error(`/api/auth/me answered ${response.status}`)
  const user = await response.json()
  return user && typeof user.user_id === 'string' && isRole(user.role) ? user : null
}

export async function logout() {
  await fetch('/api/auth/logout', { method: 'POST' })
}

// Only for local development (npm run dev): sign in as a fake user without Google. Not in the production build.
export function demoUser(role: Role): User {
  return {
    user_id: `demo-${role}`,
    name: `Demo ${ROLE_LABELS[role].toLowerCase()}`,
    email: `${role}@example.com`,
    role,
    created_at: new Date().toISOString(),
  }
}
