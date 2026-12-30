import type { InboxData } from './InboxPage'

const pending = new Map<string, Promise<InboxData>>()

export function readInbox(selected?: string | null, signal?: AbortSignal) {
  const url = selected ? '/api/inbox?tin=' + encodeURIComponent(selected) : '/api/inbox'
  if (signal) {
    return fetch(url, { signal }).then(async (response) => {
      if (!response.ok) throw new Error('Chưa tải được hộp thư.')
      return response.json() as Promise<InboxData>
    })
  }
  const existing = pending.get(url)
  if (existing) return existing

  const request = fetch(url)
    .then(async (response) => {
      if (!response.ok) throw new Error('Chưa tải được hộp thư.')
      return response.json() as Promise<InboxData>
    })
    .finally(() => pending.delete(url))
  pending.set(url, request)
  return request
}
