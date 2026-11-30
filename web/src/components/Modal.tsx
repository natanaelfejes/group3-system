import { useEffect, useRef, type ReactNode } from 'react'

// A popup in the middle of the screen, with the page greyed out behind it.
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)

  // Opens the popup when it appears. The check is there because React runs this twice in dev mode.
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal()
  }, [])

  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onClose}
      className="card m-auto w-[calc(100%-2rem)] max-w-md p-6 text-neutral-900 backdrop:bg-black/40"
    >
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="mt-4">{children}</div>
    </dialog>
  )
}
