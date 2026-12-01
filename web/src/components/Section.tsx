import type { ReactNode } from 'react'

// A white box with a small title, like "Desk control".
// If you give it an action (like a button), it shows up on the right of the title.
export function Section({
  title,
  action,
  className = '',
  children,
}: {
  title: string
  action?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section className={`card p-5 ${className}`}>
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 className="section-title sm:shrink-0 sm:whitespace-nowrap">{title}</h2>
        <div className="min-w-0 max-w-full">
          {action}
        </div>
      </div>
      {children}
    </section>
  )
}


