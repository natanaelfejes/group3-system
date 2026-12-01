// Everything about logging in is in this file. When we connect the real database login,
// this should be the only file we need to change.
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

// Local demo stopgap until Supabase Auth: take the first real user with this role from the admin list
// (only there with ENABLE_USER_ADMIN_API=1), so per-user pages have a real id. Otherwise a fake user.
// Everyone who picks the same role becomes the same person, so never turn the admin API on for a shared host.
export async function login(role: Role): Promise<User> {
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
    name: '(username)',
    email: `${role}@example.com`,
    role,
    created_at: new Date().toISOString(),
  }
}

// Saves the user in the browser, so you stay logged in when you refresh the page
const STORAGE_KEY = 'heighthub.user'

export function saveUser(user: User) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(user))
}

export function clearUser() {
  localStorage.removeItem(STORAGE_KEY)
}

export function loadUser(): User | null {
  try {
    const user = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    return user && typeof user.user_id === 'string' && isRole(user.role) ? user : null
  } catch {
    return null
  }
}
