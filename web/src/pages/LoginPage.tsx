import { ROLES, ROLE_LABELS, startGoogleLogin, type Role } from '../auth.ts'

// onDemoLogin is only used by the shortcuts, which only show in development.
export function LoginPage({ onDemoLogin, failed }: { onDemoLogin: (role: Role) => void; failed: boolean }) {
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="card w-full max-w-sm p-8">
        <h1 className="text-2xl font-bold tracking-tight">HEIGHTHUB</h1>
        <p className="mt-1 mb-6 text-sm text-neutral-600">Sign in to control your desk</p>

        <button type="button" onClick={startGoogleLogin} className="btn-primary w-full py-2.5">
          Log in with Google
        </button>
        {failed && <p className="mt-2 text-sm text-red-700">Login failed. Try again, or ask an admin if your account exists.</p>}

        {import.meta.env.DEV && (
          <div className="mt-4 border-t border-neutral-200 pt-4">
            <p className="mb-2 text-xs text-neutral-600">Development shortcut (not in production) – sign in as:</p>
            <div className="flex flex-wrap gap-2">
              {ROLES.map((role) => (
                <button key={role} type="button" onClick={() => onDemoLogin(role)} className="btn">
                  {ROLE_LABELS[role]}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
