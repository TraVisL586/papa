import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'

export interface ConfirmOptions {
  title: string
  body: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>

const ConfirmContext = createContext<ConfirmFn>(async () => false)

export function useConfirmDialog(): ConfirmFn {
  return useContext(ConfirmContext)
}

export function ConfirmDialogProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<{
    options: ConfirmOptions
    resolve: (value: boolean) => void
  } | null>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const triggerRef = useRef<HTMLElement | null>(null)

  const confirm = useCallback<ConfirmFn>((options) => {
    triggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    return new Promise<boolean>((resolve) => {
      setPending({ options, resolve })
    })
  }, [])

  function close(result: boolean) {
    const dialog = dialogRef.current
    if (dialog?.open) dialog.close()
    pending?.resolve(result)
    setPending(null)
    window.setTimeout(() => triggerRef.current?.focus(), 0)
  }

  useEffect(() => {
    const dialog = dialogRef.current
    if (!pending || !dialog) return
    if (!dialog.open) {
      dialog.showModal()
    }
  }, [pending])

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && (
        <dialog
          ref={dialogRef}
          className="papa-confirm-backdrop"
          aria-labelledby="papa-confirm-title"
          onCancel={(e) => {
            e.preventDefault()
            close(false)
          }}
        >
          <button
            type="button"
            tabIndex={-1}
            className="papa-dialog-scrim"
            aria-label="Đóng hộp thoại xác nhận"
            onClick={() => close(false)}
          />
          <div
            className="papa-confirm-card"
            data-danger={pending.options.danger ? 'true' : undefined}
          >
            <h2 id="papa-confirm-title">{pending.options.title}</h2>
            <p>{pending.options.body}</p>
            <div className="papa-confirm-actions">
              <button type="button" className="secondary" onClick={() => close(false)}>
                {pending.options.cancelLabel ?? 'Hủy'}
              </button>
              <button
                type="button"
                className={pending.options.danger ? 'papa-btn-danger' : undefined}
                autoFocus
                onClick={() => close(true)}
              >
                {pending.options.confirmLabel ?? 'Xác nhận'}
              </button>
            </div>
          </div>
        </dialog>
      )}
    </ConfirmContext.Provider>
  )
}
