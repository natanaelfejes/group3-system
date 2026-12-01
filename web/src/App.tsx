import { useEffect, useState } from 'react'
import { devLogin, fetchCurrentUser, NoAccountError, logout, setCurrentUser, type Role, type User } from './auth.ts'
import { Layout } from './components/Layout.tsx'
import { pagesFor } from './navigation.ts'
import { useActivityHeartbeat } from './presence.ts'
import { LoginPage } from './pages/LoginPage.tsx'
import {Navigate, Route, Routes, useLocation} from "react-router";

function App() {
  const [user, setUserState] = useState<User | null>(null)
  function setUser(next: User | null) {
    setCurrentUser(next) // pages read it with loadUser()
    setUserState(next)
  }
  // false until we know if there is a session, so a refresh doesn't flash the login page
  const [checked, setChecked] = useState(false)
  const [noAccount, setNoAccount] = useState(false)
  const loginFailed = noAccount || new URLSearchParams(window.location.search).has('error') // ?error= is set by the backend callback
  const path = useLocation().pathname // follows NavLink clicks and back/forward
  useActivityHeartbeat(user?.user_id) // does nothing unless the user turned it on in Settings

  const pages = user ? pagesFor(user.role) : []
  // If the URL doesn't exist, or this role isn't allowed on that page, we just show the dashboard instead
  const page = pages.find((p) => p.path === path) ?? pages[0]

  // The session is a cookie set by the backend, so on load we ask who is logged in
  useEffect(() => {
    fetchCurrentUser()
      .then(setUser)
      .catch((err) => setNoAccount(err instanceof NoAccountError)) // network or 5xx: just stay on the login page
      .finally(() => setChecked(true))
  }, [])

  // Development shortcut only (see LoginPage)
  function handleDemoLogin(role: Role) {
    devLogin(role).then(setUser)
  }

  async function handleLogout() {
    await logout().catch(() => {})
    setUser(null)
  }

  if (!checked) return null
  if (!user || !page) return <LoginPage onDemoLogin={handleDemoLogin} failed={loginFailed} />

  return (
      <>

    <Layout user={user} pages={pages} onLogout={handleLogout}>
      <Routes>
        {pages.length != 0 ? pages.map((page) => {
          return (<Route key={page.path} path={page.path} element={<page.Component user={user} />}/>)
        }) : <></>
        }
        {/* "/" and unknown URLs: an index route with a path never matched "/", so the page was empty */}
        <Route path="*" element={<Navigate to={pages.find((p) => p.isIndex)?.path ?? pages[0].path} replace />} />
      </Routes>
    </Layout>
      </>
  )
}

export default App
