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
      <div className="flex min-h-9 items-center justify-between ">
        <h2 className="section-title pr-3 sm:shrink-0 sm:whitespace-nowrap">{title}</h2>
        <div className="w-1/3 min-w-0">
          {action}
        </div>
      </div>
      {children}
    </section>
  )
}


