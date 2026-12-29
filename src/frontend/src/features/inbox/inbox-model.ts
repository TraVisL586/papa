import type { Notice } from './InboxPage'

export function inboxThreads(items: Notice[]) {
  const grouped = new Map<string, Notice[]>()
  for (const item of items) grouped.set(item.path, [...(grouped.get(item.path) ?? []), item])
  return [...grouped.values()]
    .map((items) => {
      const history = [...items].sort((a, b) => b.sentAt.localeCompare(a.sentAt))
      return { item: history[0], history }
    })
    .sort((a, b) => b.item.sentAt.localeCompare(a.item.sentAt))
}
