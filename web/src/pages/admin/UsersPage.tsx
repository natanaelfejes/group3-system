import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ApiError, createUser, deleteUser, getDesks, getUsers, updateUser, type DbDesk, type UserWithDesk } from '../../api/users.ts'
import { ROLES, ROLE_LABELS, type Role } from '../../auth.ts'
import { Modal } from '../../components/Modal.tsx'
import { ConfirmPopup } from '../maintenance/components/ConfirmPopup.tsx'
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
  // Whether the "New user" popup is open
  const [newUserOpen, setNewUserOpen] = useState(false)
  const [toDelete, setToDelete] = useState<UserWithDesk | null>(null) // the user the Delete popup asks about
  const [users, setUsers] = useState<UserWithDesk[] | null>(null) // null until the first load works
  const [desks, setDesks] = useState<DbDesk[]>([])
  const [unavailable, setUnavailable] = useState(false) // the admin API is off (404/503) or the backend is down
  const [error, setError] = useState('') // the last load or change failed
  const [busy, setBusy] = useState<string[]>([]) // ids of users with a change on its way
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
    // Loading the data when the page opens is what an effect is for (setState happens after the await)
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
      <PageHeader title="Users" description="Set roles and assign desks. Accounts appear after Google sign-in." />

      {unavailable && !users ? (
        <p className="card p-5 text-sm text-neutral-600">User management is not available right now ({error})</p>
      ) : (
      <div className="grid grid-cols-1 gap-4">
        {error && <p role="alert" className="rounded-lg border tint-danger p-3 text-sm text-danger">{error}</p>}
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
              <button type="button" className="btn-primary" disabled aria-describedby="new-user-note" onClick={() => setNewUserOpen(true)}>+ New user </button>
              <p id="new-user-note" className="basis-full text-right text-xs text-neutral-500">People get an account when they first sign in with Google.</p>
            </div>
          }
        >
          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-neutral-200 text-xs font-medium text-neutral-600">
                {['Name', 'Email', 'Role', 'Assigned desk'].map((heading) => (
                  <th key={heading} className="px-3 py-3 font-medium">{heading}</th>
                ))}
                <th className="px-3 py-3"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((user) => (
                <tr key={user.user_id} className="border-b border-neutral-200">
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
                  <td className="px-3 py-3 text-right">
                    {user.user_id === me.user_id ? (
                      <span className="text-xs text-neutral-500">{OWN_ROW}</span>
                    ) : (
                    <button
                      type="button"
                      className="btn text-danger"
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
          </div>
          {users && shown.length === 0 && (
            <p className="py-6 text-center text-sm text-neutral-500">{users.length === 0 ? 'No users yet.' : 'No users match your search.'}</p>
          )}
        </Section>
      </div>
      )}

      {toDelete && (
        <ConfirmPopup
          title={`Delete ${toDelete.name}?`}
          body="Their presets, routines and health history are deleted too."
          confirmLabel="Delete user"
          onCancel={() => setToDelete(null)}
          onConfirm={() => {
            const { user_id } = toDelete
            setToDelete(null)
            change(user_id, () => deleteUser(user_id))
          }}
        />
      )}

      {newUserOpen && (
        <NewUserModal
          desks={desks}
          onClose={() => setNewUserOpen(false)}
          onCreated={() => {
            setNewUserOpen(false)
            load()
          }}
        />
      )}
    </>
  )
}

function NewUserModal({ desks, onClose, onCreated }: { desks: DbDesk[]; onClose: () => void; onCreated: () => void }) {
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  // The inputs are not controlled, so a failed save leaves what was typed in place.
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setSaving(true)
    setError('')
    try {
      await createUser({
        name: String(form.get('name')).trim(),
        email: String(form.get('email')).trim(),
        role: form.get('role') as Role,
        desk_id: String(form.get('desk_id')) || undefined,
      })
      onCreated()
    } catch (e) {
      setError(`Could not create the user: ${messageOf(e)}`)
      setSaving(false)
    }
  }

  return (
    <Modal title="New user" onClose={onClose}>
      <form onSubmit={handleSubmit} className="grid gap-4">
        <div>
          <label htmlFor="name" className="label">Full name</label>
          <input id="name" name="name" required className="input" placeholder="e.g. Anna Jensen" />
        </div>
        <div>
          <label htmlFor="email" className="label">Work email</label>
          <p className="mb-1 text-xs text-neutral-600">Email used to sign up with Google</p>
          <input id="email" name="email" type="email" required className="input" placeholder="name@company.com" />
        </div>
        <div>
          <label htmlFor="role" className="label">Role</label>
          <select id="role" name="role" defaultValue="worker" className="input">
            {ROLE_OPTIONS}
          </select>
        </div>
        <div>
          <label htmlFor="desk_id" className="label">Assigned desk</label>
          <select id="desk_id" name="desk_id" className="input">
            <option value="">Not assigned</option>
            {deskOptions(desks, null)}
          </select>
        </div>
        {error && <p role="alert" className="rounded-lg border tint-danger p-3 text-sm text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={saving}>Create user</button>
        </div>
      </form>
    </Modal>
  )
}
