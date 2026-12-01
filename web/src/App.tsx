import { useEffect, useState } from 'react'
import { devLogin, fetchCurrentUser, logout, setCurrentUser, type Role, type User } from './auth.ts'
import { Layout } from './components/Layout.tsx'
import { pagesFor } from './navigation.ts'
import { useActivityHeartbeat, useAskLockOnFirstClick } from './presence.ts'
import { LoginPage } from './pages/LoginPage.tsx'
import {Navigate, Route, Routes} from "react-router";

function App() {
  const [user, setUserState] = useState<User | null>(null)
  function setUser(next: User | null) {
    setCurrentUser(next) // pages read it with loadUser()
    setUserState(next)
  }
  // false until we know if there is a session, so a refresh doesn't flash the login page
  const [checked, setChecked] = useState(false)
  const [loginFailed, setLoginFailed] = useState(new URLSearchParams(window.location.search).has('error'))
  const [path, setPath] = useState(window.location.pathname)
  useActivityHeartbeat(user?.user_id) // on by default, does nothing once the user turned it off in Settings
  useAskLockOnFirstClick(user?.user_id) // the screen-lock permission, asked once at the first click

  // Makes the browser's back and forward buttons work
  useEffect(() => {
    const onPopState = () => setPath(window.location.pathname)
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const pages = user ? pagesFor(user.role) : []
  // If the URL doesn't exist, or this role isn't allowed on that page, we just show the dashboard instead
  const page = pages.find((p) => p.path === path) ?? pages[0]

  // The session is a cookie set by the backend, so on load we ask who is logged in
  useEffect(() => {
    fetchCurrentUser()
      .then(setUser)
      .catch(() => setLoginFailed(true))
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

    <Layout user={user} pages={pages} currentPath={page.path} onLogout={handleLogout}>
      <Routes>
        {pages.length != 0 ? pages.map((page) => {
          return (<Route key={page.path} path={page.path} Component={page.Component}/>)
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
