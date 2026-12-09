import type { ReactNode } from 'react'
import { ROLE_LABELS, type User } from '../auth.ts'
import type { Page } from '../navigation.ts'
import {NavLink, useLocation} from "react-router";
import { askLockDetection, canDetectLock, DESK_NOTICE, saveShareActivity, useDeskNoticeSeen, useShareActivity, UUID } from '../presence.ts'

type LayoutProps = {
  user: User
  pages: Page[]
  onLogout: () => void
  children: ReactNode
}

// "Presets & routines" does not fit on one line in the phone menu.
const SHORT_LABELS: Record<string, string> = { 'Presets & routines': 'Presets' }

// Shown once per person, on any page, before the first heartbeat is sent. Not when sharing is off or the id is no uuid.
function DeskNotice({ userId }: { userId: string }) {
  const [seen, close] = useDeskNoticeSeen(userId)
  const sharing = useShareActivity(userId)
  if (seen || !sharing || !UUID.test(userId)) return null
  return (
    <div role="note" className="flex flex-wrap items-center gap-3 border-b border-neutral-200 px-4 py-3 text-sm md:px-6">
      <span className="flex-1">{DESK_NOTICE}</span>
      {canDetectLock && (
        <button type="button" className="btn" onClick={() => askLockDetection().finally(close)}>
          Allow lock detection
        </button>
      )}
      <button type="button" className="btn" onClick={close}>OK</button>
      <button
        type="button"
        className="btn"
        onClick={() => {
          saveShareActivity(userId, false)
          close()
        }}
      >
        Turn off
      </button>
    </div>
  )
}

// The header and the menu that are around every page once you're logged in.
// On a computer the menu is on the left, on a phone it moves to the bottom of the screen.
export function Layout({ user, pages, onLogout, children }: LayoutProps) {
  const { pathname } = useLocation()
  // A page is current on its own path and below it. A single desk (/desk/:id) belongs to Desks, and "/" is the index page.
  const isCurrent = (page: Page) =>
    pathname === page.path || pathname.startsWith(page.path + '/') || (page.path === '/desks' && pathname.startsWith('/desk/')) || (page.isIndex && pathname === '/')

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center justify-between border-b border-neutral-200 bg-white px-4 py-3 md:px-6">
        <div className="flex items-center gap-3">
          <span className="text-lg font-bold tracking-tight">HeightHub</span>
          <span className="hidden text-xs text-neutral-600 sm:inline">
            {ROLE_LABELS[user.role]}
          </span>
        </div>
        <div className="flex items-center gap-4 text-sm">
          {(user.name || user.email) && <span className="hidden sm:inline">Hi, {user.name || user.email}</span>}
          <button type="button" onClick={onLogout} className="underline underline-offset-2 hover:text-neutral-600">
            Log out
          </button>
        </div>
      </header>
      <DeskNotice userId={user.user_id} />

      {/* Extra space at the bottom on phones, so the bottom menu doesn't cover the page */}
      <div className="h-full flex flex-1 gap-4 p-4 pb-20 md:pb-4">
        <nav className="card hidden w-48 shrink-0 p-2 md:block">
          {pages.map((page) => {
              if(page.isTopLevel) {
                  return (<NavLink to={page.path} key={page.path}
                                   className={isCurrent(page) ? "nav-link nav-link-active" : "nav-link"}>
                      <page.icon/>
                      {page.label}
                  </NavLink>);
              }
              }
          )}
        </nav>
        <main key={pages.find(isCurrent)?.path ?? pathname} className="page-fade h-full min-w-0 flex-1">{children}</main>
      </div>

      <nav className="fixed inset-x-0 bottom-0 flex h-16 overflow-x-auto border-t border-neutral-200 bg-white md:hidden">
          {pages.map((page) => {
                  if(page.isTopLevel) {
                      return (<NavLink to={page.path} key={page.path}
                                       className={isCurrent(page) ? 'tab-link tab-link-active' : 'tab-link'}>
                          <page.icon/>
                          <span className="whitespace-nowrap">{SHORT_LABELS[page.label] ?? page.label}</span>
                      </NavLink>);
                  }
              }
          )}
      </nav>
    </div>
  )
}
