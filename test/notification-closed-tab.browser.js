/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  const appUrl = new URL(page.url())
  if (!['localhost', '127.0.0.1'].includes(appUrl.hostname))
    throw new Error('Use a dedicated local browser session for this test')
  const origin = appUrl.origin
  const context = page.context()
  await context.grantPermissions(['notifications'], { origin })
  // Keep a blank page for DevTools while all PAPA tabs are closed.
  const anchor = await context.newPage()
  const cdp = await context.newCDPSession(anchor)
  const registrations = new Map()
  cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations: entries }) => {
    for (const entry of entries)
      if (entry.scopeURL === origin + '/' && !entry.isDeleted)
        registrations.set(entry.scopeURL, entry.registrationId)
  })
  await cdp.send('ServiceWorker.enable')
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js')
    await navigator.serviceWorker.ready
  })
  const worker = context.serviceWorkers().find((candidate) => candidate.url() === origin + '/sw.js')
  const registrationId = registrations.get(origin + '/')
  if (!worker || !registrationId)
    throw new Error('Browser did not report the notification worker registration')
  await page.close()
  const path = '/ca-nhan/cuoc-hen/2d8f0a11-4b22-4c33-9d44-112233445501'
  const tag = 'qa-browser-delivered-' + Date.now()
  try {
    const appTabs = await worker.evaluate(
      async () =>
        (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).length,
    )
    if (appTabs) throw new Error('An app tab was still open')
    await cdp.send('ServiceWorker.deliverPushMessage', {
      origin,
      registrationId,
      data: JSON.stringify({ title: 'Nhắc hẹn thử', body: 'Dữ liệu mô phỏng', path, tag }),
    })
    const destination = await worker.evaluate(async (tag) => {
      for (const deadline = Date.now() + 8_000; Date.now() < deadline;) {
        const [notice] = await self.registration.getNotifications({ tag })
        if (notice) {
          const url = notice.data.url
          notice.close()
          return url
        }
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      throw new Error('Browser did not display the injected Web Push notification')
    }, tag)
    if (destination !== origin + path + '?trong-chat=1') throw new Error('Wrong notification URL')
    return { appTabs, destination }
  } finally {
    await cdp.detach()
    await context.clearPermissions()
  }
}
