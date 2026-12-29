/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  await page.addInitScript(() => {
    if (window.__noticeAudioPatched) return
    window.__noticeAudioPatched = true
    window.__chimes = 0
    const original = AudioContext.prototype.createOscillator
    AudioContext.prototype.createOscillator = function () {
      const oscillator = original.call(this),
        start = oscillator.start.bind(oscillator)
      oscillator.start = (...args) => {
        window.__chimes++
        return start(...args)
      }
      return oscillator
    }
    localStorage.removeItem('papa-notice-sound')
  })
  let calls = 0
  const old = {
    id: 'baseline',
    sentAt: new Date().toISOString(),
    title: 'Khoản ứng',
    body: 'Tin cũ',
    path: '/tai-chinh/doi-soat/old',
    caseKind: 'repayment',
  }
  const current = {
    ...old,
    id: 'fresh-' + Date.now(),
    path: '/tai-chinh/doi-soat/new',
    presentation: {
      subject: 'Ứng tiền bữa ăn',
      source: 'simulated',
      status: 'open',
      actionLabel: 'Xem đối soát',
      message:
        'Mình đã rà khoản ứng tiền bữa ăn sau ba ngày. Đã thấy 200.000 ₫ chuyển lại, còn 200.000 ₫ theo phần đã xác nhận. Bạn đã nhận phần còn lại qua nguồn khác chưa?',
    },
  }
  let items = [old]
  await page.route('**/api/inbox', (route) => {
    calls++
    return route.fulfill({ json: { items, available: true, publicKey: null } })
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('http://127.0.0.1:3089/hop-thu')
  await page.getByText('Tin cũ', { exact: true }).waitFor()
  if (await page.locator('.live-notice').count()) throw new Error('History must not interrupt')
  await page.getByText('Thông báo & âm báo', { exact: true }).click()
  await page.getByRole('button', { name: 'Bật âm báo', exact: true }).click()
  await page.getByText('Đã bật âm báo cho tin mới.', { exact: true }).waitFor()
  const initial = await page.evaluate(() => window.__chimes)
  if (initial !== 1) throw new Error('AudioContext did not run after explicit user interaction')
  items = [current, old]
  await page.locator('.live-notice').waitFor({ timeout: 12000 })
  const rect = await page.locator('.live-notice').boundingBox()
  if (rect.height > 180 || rect.width > 390) throw new Error('Mobile banner too large')
  if ((await page.evaluate(() => window.__chimes)) !== initial + 1)
    throw new Error('New notice must chime once')
  await page.waitForFunction(() => document.querySelector('.notice-count')?.textContent === '1')
  await page.screenshot({ path: 'C:/Users/USER/AppData/Local/Temp/finance-compact-banner.png' })
  await page.getByRole('button', { name: 'Đóng thông báo', exact: true }).click()
  // Refresh the same batch several times: it must never replay.
  await page.getByRole('button', { name: 'Làm mới', exact: true }).click()
  await page.waitForTimeout(5500)
  if (await page.locator('.live-notice').count()) throw new Error('Old notice replayed')
  if ((await page.evaluate(() => window.__chimes)) !== initial + 1)
    throw new Error('Repeated poll chimed again')
  items = [{ ...current, id: current.id + '-again' }, old]
  await page.locator('.live-notice').waitFor({ timeout: 12000 })
  items = [{ ...items[0], presentation: { ...current.presentation, status: 'closed' } }, old]
  await page.locator('.live-notice').waitFor({ state: 'hidden', timeout: 12000 })
  await page.screenshot({ path: 'C:/Users/USER/AppData/Local/Temp/finance-compact-inbox.png' })
  await page.unroute('**/api/inbox')
  return 'PASS silent history, real AudioContext unlocked by click, one chime/new banner, no replay, compact 390px UI; network notice data is a fixture'
}
