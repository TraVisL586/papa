import { useEffect, useState } from 'react'
import type { Notice } from '../inbox/InboxPage'
import { readInbox } from '../inbox/inbox-request'
import { inboxThreads } from '../inbox/inbox-model'

/** Reuse inbox presentation so the wallet does not invent a second notification policy. */
export function FinanceUpdates({ revision }: { revision: number }) {
  const [items, setItems] = useState<Notice[]>([])
  useEffect(() => {
    const controller = new AbortController()
    void readInbox()
      .then((data) => {
        if (!controller.signal.aborted) setItems(data.items ?? [])
      })
      .catch(() => {})
    const update = (event: Event) =>
      setItems((event as CustomEvent<{ items: Notice[] }>).detail.items ?? [])
    window.addEventListener('papa-inbox-update', update)
    return () => {
      controller.abort()
      window.removeEventListener('papa-inbox-update', update)
    }
  }, [revision])
  const open = inboxThreads(items)
    .map((thread) => thread.item)
    .filter(
      (item) =>
        ['finance', 'repayment'].includes(item.caseKind ?? '') &&
        item.presentation?.status === 'open' &&
        !item.presentation.hidden,
    )
    .slice(0, 3)
  if (!open.length) return null
  return (
    <section className="panel finance-updates" aria-label="Việc cần chú ý">
      <h2>PAPA đang để ý giúp bạn</h2>
      {open.map((item) => (
        <article key={item.id}>
          <p>{item.presentation!.message}</p>
          <a href={item.path}>{item.presentation!.actionLabel} →</a>
        </article>
      ))}
    </section>
  )
}
