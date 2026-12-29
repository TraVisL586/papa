import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'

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

  const confirm = useCallback<ConfirmFn>((options) => {
    return new Promise<boolean>((resolve) => {
      setPending({ options, resolve })
    })
  }, [])

  function close(result: boolean) {
    pending?.resolve(result)
    setPending(null)
  }

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && (
        <div
          className="papa-confirm-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="papa-confirm-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) close(false)
          }}
        >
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
        </div>
      )}
    </ConfirmContext.Provider>
  )
}
