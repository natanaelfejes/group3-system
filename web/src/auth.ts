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
export class NoAccountError extends Error {}

export async function fetchCurrentUser(): Promise<User | null> {
  const response = await fetch('/api/auth/me')
  if (response.status === 401) return null
  // 403: signed in with Google, but no HeightHub account
  if (response.status === 403) throw new NoAccountError()
  if (!response.ok) throw new Error(`/api/auth/me answered ${response.status}`)
  const user = await response.json()
  return user && typeof user.user_id === 'string' && isRole(user.role) ? user : null
}

export async function logout() {
  await fetch('/api/auth/logout', { method: 'POST' })
}

// Only for local development (npm run dev): sign in without Google. Not in the production build.
// Takes the first real user with this role from the admin list (only there with ENABLE_USER_ADMIN_API=1),
// so per-user pages have a real id. Otherwise a fake user.
export async function devLogin(role: Role): Promise<User> {
  try {
    const response = await fetch('/api/users')
    if (response.ok) {
      const match = ((await response.json()) as User[]).find((user) => user.role === role)
      if (match) return match
    }
  } catch {
    // no backend: fall through to the fake user
  }
  return {
    user_id: `demo-${role}`,
    name: `Demo ${ROLE_LABELS[role].toLowerCase()}`,
    email: `${role}@example.com`,
    role,
    created_at: new Date().toISOString(),
  }
}

// The logged-in user, set by App. Pages read it with loadUser() (the session itself is the backend cookie).
let currentUser: User | null = null

export function setCurrentUser(user: User | null) {
  currentUser = user
}

export function loadUser(): User | null {
  return currentUser
}
