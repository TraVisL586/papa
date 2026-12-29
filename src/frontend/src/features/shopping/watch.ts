const casePrefix = '/gio-theo-doi/'

export type ShoppingNotice = { title: string; body: string; path: string }

export type WatchedCart<
  State = { branch: string | null },
  Plan = unknown,
  Observation = unknown,
> = {
  snapshot: { state: State; plan: Plan; catalog?: boolean }
  source: 'test' | 'abby'
  observation: Observation
  current: boolean
  checkedAt: string
  canStop: boolean
  stopReason?: string
  revision: number
  resumeVersion: string
}

export const watchPath = (id: string) => casePrefix + encodeURIComponent(id)
export const watchEndpoint = (id: string) => '/api/shopping/watches/' + encodeURIComponent(id)
export const watchSourceLabel = (source: WatchedCart['source']): 'simulated' | 'live' =>
  source === 'test' ? 'simulated' : 'live'

export function watchIdFromPath(path: string) {
  if (!path.startsWith(casePrefix)) return null
  const id = path.slice(casePrefix.length)
  return /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ? id : null
}

export async function loadWatch<Watch extends WatchedCart>(
  id: string,
  signal: AbortSignal,
): Promise<Watch | null> {
  const response = await fetch(watchEndpoint(id), { signal })
  if (response.status === 404) return null
  if (!response.ok) throw new Error('Mình chưa tải được hồ sơ theo dõi.')
  return response.json()
}

export async function loadShoppingUpdate(signal: AbortSignal) {
  const inbox = await fetch('/api/inbox', { signal })
  if (!inbox.ok) throw new Error('Mình chưa tải được cập nhật.')
  const { items } = (await inbox.json()) as { items: ShoppingNotice[] }
  for (const notice of items) {
    const id = watchIdFromPath(notice.path)
    if (!id) continue
    const watch = await loadWatch(id, signal)
    const branch = watch?.snapshot.state.branch
    if (!branch || !watch?.current || !watch.canStop || !['test', 'abby'].includes(watch.source))
      continue
    return { ...notice, branch, source: watchSourceLabel(watch.source) }
  }
  return null
}
