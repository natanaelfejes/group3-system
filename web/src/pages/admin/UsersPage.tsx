import { useState, type FormEvent } from 'react'
import { ROLES, ROLE_LABELS } from '../../auth.ts'
import { Modal } from '../../components/Modal.tsx'
import { PageHeader } from '../../components/PageHeader.tsx'
import { Section } from '../../components/Section.tsx'

const ROLE_OPTIONS = ROLES.map((role) => (
  <option key={role} value={role}>{ROLE_LABELS[role]}</option>
))

export function UsersPage() {
  // Whether the "New user" popup is open
  const [newUserOpen, setNewUserOpen] = useState(false)

  return (
    <>
      <PageHeader title="Users" description="Create accounts, set roles and assign desks." />

      <div className="grid gap-4">
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {['Users', 'Desks', 'Assigned desks', 'Free desks'].map((label) => (
            <div key={label} className="card p-4">
              <p className="text-xs text-neutral-600">{label}</p>
              <p className="mt-1 text-xl font-semibold">--</p>{/* - is a placeholder for now*/}
            </div>
          ))}
        </div>

        <Section
          title="All users"
          action={
            <div className="flex flex-wrap justify-end gap-2">
              <input type="search" aria-label="Search users" placeholder="Search name or email…" className="input w-48 lg:w-60" />
              <select aria-label="Filter by role" className="input w-auto">
                <option value="">All roles</option>
                {ROLE_OPTIONS}
              </select>
              <button type="button" className="btn-primary" onClick={() => setNewUserOpen(true)}>+ New user </button>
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
            {/* The users will be listed here, with dropdowns for the role and desk + Edit and Delete buttons */}
          </table>
          <p className="py-6 text-center text-sm text-neutral-500">No users yet.</p>
        </Section>
      </div>

      {newUserOpen && <NewUserModal onClose={() => setNewUserOpen(false)} />}
    </>
  )
}

function NewUserModal({ onClose }: { onClose: () => void }) {

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    onClose()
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
          <select id="desk_id" name="desk_id" className="input"> {/* unassigned desk will be listed */}
            <option value="">Not assigned</option> 
          </select>
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary">Create user</button>
        </div>
      </form>
    </Modal>
  )
}
