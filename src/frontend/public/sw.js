function internalUrl(path) {
  if (typeof path !== 'string' || !path.trim()) return null
  try {
    const url = new URL(path, self.location.origin)
    return url.origin === self.location.origin && !url.username && !url.password ? url : null
  } catch {
    return null
  }
}

async function resolveFreshNotice(message) {
  if (typeof fetch !== 'function' || typeof message?.tag !== 'string' || !message.tag) {
    return { show: true, body: message?.body }
  }
  try {
    const response = await fetch('/api/inbox', { credentials: 'same-origin', cache: 'no-store' })
    if (!response.ok) return { show: false }
    const data = await response.json()
    const items = Array.isArray(data?.items) ? data.items : []
    const item = items.find((entry) => entry?.id === message.tag)
    if (!item) return { show: false }
    const presentation = item.presentation
    if (presentation?.hidden === true || presentation?.status === 'closed') {
      return { show: false }
    }
    const freshBody =
      typeof presentation?.message === 'string' && presentation.message.trim()
        ? presentation.message
        : message.body
    return { show: true, body: freshBody }
  } catch {
    return { show: false }
  }
}

self.addEventListener('push', (event) => {
  let message
  try {
    message = event.data?.json()
  } catch {
    return
  }
  if (typeof message?.title !== 'string') return

  const url = internalUrl(message.path)
  if (!url) return
  if (url.pathname.startsWith('/ca-nhan/cuoc-hen/')) url.searchParams.set('trong-chat', '1')

  event.waitUntil(
    (async () => {
      const fresh = await resolveFreshNotice(message)
      if (!fresh.show) return
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const hasVisibleClient = clients.some((client) => client.visibilityState === 'visible')
      await Promise.all([
        self.registration.showNotification(message.title, {
          body: fresh.body,
          tag: message.tag,
          icon: '/icons/app-192.png',
          silent: hasVisibleClient,
          data: { url: url.href },
          ...(message.urgent === true
            ? {
                requireInteraction: true,
                actions: [{ action: 'open-call', title: 'Mở lời mời gọi' }],
              }
            : {}),
        }),
        ...clients.map((client) =>
          typeof client.postMessage === 'function'
            ? client.postMessage({ type: 'papa-push' })
            : undefined,
        ),
      ])
    })(),
  )
})

async function openNotification(url) {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  for (const client of clients) {
    if (client.url !== url.href) continue
    try {
      if (await client.focus()) return
    } catch {
      /* The matching tab may have closed. */
    }
  }
  await self.clients.openWindow(url.href)
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = internalUrl(event.notification.data?.url)
  if (url) event.waitUntil(openNotification(url))
})
