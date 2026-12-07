import { useEffect, useRef, useState } from 'react'
import { ApiError, deleteUser, getDesks, getUsers, updateUser, type DbDesk, type UserWithDesk } from '../../api/users.ts'
import { ROLES, ROLE_LABELS, type Role } from '../../auth.ts'
import { Modal } from '../../components/Modal.tsx'
import { StatusTile } from '../../components/StatusTile.tsx'
import { PageHeader } from '../../components/PageHeader.tsx'
import { Section } from '../../components/Section.tsx'
import type { PageProps } from '../../navigation.ts'

const ROLE_OPTIONS = ROLES.map((role) => (
  <option key={role} value={role}>{ROLE_LABELS[role]}</option>
))

// There is no desk number in the database, so a desk is named by its maker and the first 4 letters of its id.
const deskLabel = (desk: DbDesk) => `${desk.manufacturer} ${desk.desk_id.slice(0, 4)}${desk.user_id ? '' : ' (free)'}`

// The desks a user can pick: all free desks, plus the desk they already have.
const deskOptions = (desks: DbDesk[], current: string | null) =>
  desks
    .filter((desk) => desk.user_id === null || desk.desk_id === current)
    .map((desk) => <option key={desk.desk_id} value={desk.desk_id}>{deskLabel(desk)}</option>)

const OWN_ROW = "You can't remove your own admin access."

const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')

export function UsersPage({ user: me }: PageProps) {
  const [toDelete, setToDelete] = useState<UserWithDesk | null>(null)
  const [users, setUsers] = useState<UserWithDesk[] | null>(null) // null until the first load works
  const [desks, setDesks] = useState<DbDesk[]>([])
  const [unavailable, setUnavailable] = useState(false) // the admin API is off (404/503) or the backend is down
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const [roleFilter, setRoleFilter] = useState('')
  // Counts the loads. If an older load finishes after a newer one, its answer is thrown away.
  const lastLoad = useRef(0)

  async function load() {
    const id = ++lastLoad.current
    try {
      const [newUsers, newDesks] = await Promise.all([getUsers(), getDesks()])
      if (id !== lastLoad.current) return
      setUsers(newUsers)
      setDesks(newDesks)
      setUnavailable(false)
    } catch (e) {
      if (id !== lastLoad.current) return
      setUnavailable(e instanceof ApiError && e.unavailable)
      setError(messageOf(e)) // the old lists stay on the screen
    }
  }

  useEffect(() => {
    // Initial load. setState runs after the await.
    // oxlint-disable-next-line react/set-state-in-effect
    load()
  }, [])

  // Runs one change (new role, new desk, delete), then reloads so the page shows what the backend has.
  async function change(userId: string, action: () => Promise<unknown>) {
    setError('')
    setBusy((ids) => [...ids, userId])
    try {
      await action()
    } catch (e) {
      setError(messageOf(e))
    }
    await load()
    setBusy((ids) => ids.filter((id) => id !== userId))
  }

  const query = search.trim().toLowerCase()
  const shown = (users ?? []).filter(
    (user) =>
      (!roleFilter || user.role === roleFilter) &&
      (user.name.toLowerCase().includes(query) || user.email.toLowerCase().includes(query)),
  )
  const assigned = desks.filter((desk) => desk.user_id !== null).length
  const counts = users && [users.length, desks.length, assigned, desks.length - assigned]

  return (
    <>
      <PageHeader title="Users" description="Create accounts, set roles and assign desks." />

      {unavailable && !users ? (
        <p className="card p-5 text-sm text-neutral-600">User management is not available right now ({error})</p>
      ) : (
      <div className="grid gap-4">
        {error && <p role="alert" className="rounded-lg bg-neutral-100 p-3 text-sm">{error}</p>}
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {['Users', 'Desks', 'Assigned desks', 'Free desks'].map((label, i) => (
            <StatusTile key={label} label={label} value={counts ? String(counts[i]) : undefined} />
          ))}
        </div>

        <Section
          title="All users"
          action={
            <div className="flex flex-wrap justify-end gap-2">
              <input type="search" aria-label="Search users" placeholder="Search name or email…" className="input w-48 lg:w-60" value={search} onChange={(e) => setSearch(e.target.value)} />
              <select aria-label="Filter by role" className="input w-auto" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
                <option value="">All roles</option>
                {ROLE_OPTIONS}
              </select>
              <p className="basis-full text-right text-xs text-neutral-500">People get an account when they first sign in with Google.</p>
            </div>
          }
        >
          <table className="w-full text-left text-sm">
            <thead className="section-title bg-neutral-100">
              <tr>
                {['Name', 'Email', 'Role', 'Assigned desk', 'Actions'].map((heading) => (
                  <th key={heading} className="px-3 py-2 font-medium">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((user) => (
                <tr key={user.user_id} className="border-b border-neutral-200 last:border-b-0">
                  <td className="px-3 py-3">{user.name}</td>
                  <td className="px-3 py-3 text-neutral-600">{user.email}</td>
                  <td className="px-3 py-3">
                    <select
                      className="input w-auto"
                      aria-label={`Role of ${user.name}`}
                      value={user.role}
                      disabled={busy.includes(user.user_id) || user.user_id === me.user_id}
                      title={user.user_id === me.user_id ? OWN_ROW : undefined}
                      onChange={(e) => change(user.user_id, () => updateUser(user.user_id, { role: e.target.value as Role }))}
                    >
                      {ROLE_OPTIONS}
                    </select>
                  </td>
                  <td className="px-3 py-3">
                    <select
                      className="input w-auto"
                      aria-label={`Desk of ${user.name}`}
                      value={user.desk_id ?? ''}
                      disabled={busy.includes(user.user_id)}
                      onChange={(e) => change(user.user_id, () => updateUser(user.user_id, { desk_id: e.target.value || null }))}
                    >
                      <option value="">Not assigned</option>
                      {deskOptions(desks, user.desk_id)}
                    </select>
                  </td>
                  <td className="px-3 py-3">
                    {user.user_id === me.user_id ? (
                      <span className="text-xs text-neutral-500">{OWN_ROW}</span>
                    ) : (
                    <button
                      type="button"
                      className="btn"
                      aria-label={`Delete ${user.name}`}
                      disabled={busy.includes(user.user_id)}
                      onClick={() => setToDelete(user)}
                    >
                      Delete
                    </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {users && shown.length === 0 && (
            <p className="py-6 text-center text-sm text-neutral-500">{users.length === 0 ? 'No users yet.' : 'No users match your search.'}</p>
          )}
        </Section>
      </div>
      )}

      {toDelete && (
        <Modal title={`Delete ${toDelete.name}?`} onClose={() => setToDelete(null)}>
          <p className="text-sm">Their presets, routines and health history are deleted too.</p>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => setToDelete(null)}>Cancel</button>
            <button
              type="button"
              className="btn-primary"
              onClick={() => {
                const { user_id } = toDelete
                setToDelete(null)
                change(user_id, () => deleteUser(user_id))
              }}
            >
              Delete
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
