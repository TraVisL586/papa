/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  const base = await page.evaluate(() => location.origin)
  const watchId = '24a66fce-9806-443c-87d7-4a39f954b68a'
  const bill = { amountVnd: 0, dueDate: null, paid: true }
  const forecast = {
    status: 'short',
    through: '2026-12-07',
    shortfallVnd: 300000,
    firstShortfallDate: '2026-12-01',
    firstShortfallVnd: 300000,
    projectedBalanceVnd: -300000,
    timeline: [],
  }
  await page.route('**/api/finance/studio', (route) =>
    route.fulfill({
      json: {
        available: true,
        revision: 1,
        balanceVnd: 700000,
        openingBalanceVnd: 700000,
        anchorDate: '2026-11-30',
        entries: [],
        external: [],
        scenarios: [],
        decisions: {},
        bills: { electricity: bill, water: bill },
        analysis: { candidates: [], estimatedForecast: forecast },
      },
    }),
  )
  const watchPath = '/tai-chinh/dong-tien/' + watchId
  await page.route('**/api/finance/watch', (route) =>
    route.fulfill({
      json: {
        available: true,
        id: watchId,
        enabled: true,
        revision: 1,
        days: 10,
        artifact: {
          balanceVnd: 100000,
          amountVnd: 0,
          pendingIncomingVnd: 0,
          shortfallVnd: 250000,
          maximumPurchaseVnd: 0,
          status: 'short',
          through: '2026-12-10',
          missingFacts: [],
          timeline: [
            {
              id: 'electricity',
              label: 'Tiền điện',
              dueDate: '2026-12-05',
              amountVnd: 350000,
              projectedBalanceVnd: -250000,
              overdue: false,
            },
          ],
        },
      },
    }),
  )
  await page.route('**/api/inbox', (route) =>
    route.fulfill({
      json: {
        available: true,
        publicKey: null,
        items: [
          {
            id: watchId,
            title: 'Bạn cần giữ tiền cho hóa đơn sắp tới',
            body: 'Thiếu tiền điện',
            sentAt: '2026-11-30T04:00:00Z',
            caseKind: 'finance',
            path: watchPath,
          },
        ],
      },
    }),
  )
  const analysis = page.locator('#finance-analysis')
  const visibleForecast = analysis.getByRole('button', { name: 'Khoản định kỳ', exact: true })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(base + '/tai-chinh')
  await page.getByRole('link', { name: 'Xem căn cứ', exact: true }).click()
  await visibleForecast.waitFor({ timeout: 4500 })
  await page.getByText('Dự báo và khoản định kỳ', { exact: true }).click()
  await visibleForecast.waitFor({ state: 'hidden' })
  await page.getByRole('link', { name: 'Xem căn cứ', exact: true }).click()
  await visibleForecast.waitFor()
  await page.goto(base + '/hop-thu')
  await page.getByRole('link', { name: /Xem dự báo/ }).click()
  await page.waitForURL((url) => url.pathname === watchPath)
  await visibleForecast.waitFor({ timeout: 4500 })
  await analysis.getByRole('heading', { name: 'Dòng tiền đến 2026-12-10' }).waitFor()
  await analysis.getByText('Tiền điện', { exact: true }).waitFor()
  await page.goto(base + '/tai-chinh/dong-tien/' + '00000000-0000-0000-0000-000000000000')
  await page.getByText('Không tìm thấy hồ sơ dòng tiền trong phiên này.').waitFor()
  if (await visibleForecast.isVisible()) throw new Error('Foreign watch must not open forecast')
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(base + '/hop-thu')
    const nav = page.getByRole('navigation', { name: 'Điều hướng chính' })
    await nav.getByRole('link', { name: 'Giỏ hàng', exact: true }).click()
    await page.waitForURL((url) => url.pathname === '/mua-sam' && url.hash === '#gio')
    await page.getByRole('heading', { name: 'Giỏ nguyên liệu' }).waitFor()
    const shopQuery = await page.evaluate(() => location.search)
    if (!shopQuery) throw new Error('Expected an active shopping conversation')
    await nav.getByRole('link', { name: 'Giỏ hàng', exact: true }).click()
    if ((await page.evaluate(() => location.search)) !== shopQuery)
      throw new Error('Opening cart changed the shopping conversation')
    await nav.getByRole('link', { name: 'Tài chính', exact: true }).click()
    await page.waitForURL((url) => url.pathname === '/tai-chinh')
    await page.getByRole('heading', { name: 'Tài chính', exact: true }).waitFor()
    if ((await page.evaluate(() => location.pathname)) !== '/tai-chinh')
      throw new Error('Shopping initialization replaced the Finance URL')
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth))
      throw new Error(`Overflow at ${width}px`)
  }
  return 'PASS forecast disclosure and shared navigation on desktop/mobile'
}
