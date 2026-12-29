/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  let calls = 0,
    fail = false,
    documents = 0
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++
  })
  await page.route('**/api/inbox', async (route) => {
    calls++
    await page.waitForTimeout(600)
    if (fail) return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        available: true,
        items: [
          {
            id: 'perf-fixture',
            sentAt: new Date().toISOString(),
            title: 'Tin kiểm thử',
            body: 'Nội dung nguồn đã đọc',
            path: '/tai-chinh',
            caseKind: 'repayment',
            presentation: {
              subject: 'Khoản thử',
              message: 'Nội dung nguồn đã đọc',
              source: 'simulated',
              status: 'open',
              actionLabel: 'Xem đối soát',
            },
          },
        ],
      }),
    })
  })
  const started = Date.now()
  await page.goto('http://127.0.0.1:3089/hop-thu')
  await page.getByText('Nội dung nguồn đã đọc', { exact: true }).first().waitFor()
  if (calls !== 1)
    throw new Error('InboxPage and LiveNotifications made duplicate requests: ' + calls)
  const shownMs = Date.now() - started
  fail = true
  await page.getByRole('button', { name: 'Làm mới', exact: true }).click()
  await page.getByText('Chưa tải được tin nhắn. Bạn thử làm mới nhé.', { exact: true }).waitFor()
  if (!(await page.getByText('Nội dung nguồn đã đọc', { exact: true }).first().isVisible()))
    throw new Error('Refresh failure erased visible inbox')
  fail = false
  const before = documents
  await page.getByRole('link', { name: 'Xem đối soát →', exact: true }).click()
  await page.getByRole('heading', { name: 'Tài chính', exact: true }).waitFor()
  await page.goBack()
  await page.getByRole('heading', { name: 'Hộp thư', exact: true }).waitFor()
  await page.getByText('Nội dung nguồn đã đọc', { exact: true }).first().waitFor()
  if (documents !== before) throw new Error('Inbox navigation reloaded the document')
  console.log(
    JSON.stringify({
      result:
        'PASS one initial request despite two consumers; refresh error retains rendered messages; inbox detail/back does not reload document',
      calls,
      shownMs,
      artificialApiDelayMs: 600,
    }),
  )
}
