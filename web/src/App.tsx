import { useEffect, useState } from 'react'
import { clearUser, loadUser, login, saveUser, type Role, type User } from './auth.ts'
import { Layout } from './components/Layout.tsx'
import { pagesFor } from './navigation.ts'
import { useActivityHeartbeat } from './presence.ts'
import { LoginPage } from './pages/LoginPage.tsx'
import {Navigate, Route, Routes} from "react-router";

function App() {
  const [user, setUser] = useState<User | null>(loadUser)
  const [path, setPath] = useState(window.location.pathname)
  useActivityHeartbeat(user?.user_id) // does nothing unless the user turned it on in Settings

  // Makes the browser's back and forward buttons work
  useEffect(() => {
    const onPopState = () => setPath(window.location.pathname)
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const pages = user ? pagesFor(user.role) : []
  // If the URL doesn't exist, or this role isn't allowed on that page, we just show the dashboard instead
  const page = pages.find((p) => p.path === path) ?? pages[0]

  // TODO - To be altered later
  async function handleLogin(role: Role) {
    const loggedIn = await login(role)
    saveUser(loggedIn)
    setUser(loggedIn)
  }

// TODO - To be altered later
  function handleLogout() {
    clearUser()
    setUser(null)
  }

  if (!user || !page) return <LoginPage onLogin={handleLogin} />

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
