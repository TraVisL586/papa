/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  const base = 'http://127.0.0.1:3089'
  await page.context().clearCookies()
  await page.goto(base + '/')
  const source = await (await page.request.get(base + '/api/finance/studio')).json()
  const sample = await (
    await page.request.get(
      base + '/api/finance/studio/scenarios/group-confirmed?anchorDate=2026-11-29',
    )
  ).json()
  sample.entries = sample.entries.filter(
    (row) => !['Chi tiêu sinh hoạt', 'Tiền thuê nhà', 'Lương'].includes(row.memo),
  )
  const applied = await page.request.post(base + '/api/finance/studio', {
    data: {
      ...sample,
      revision: source.revision,
      requestId: await page.evaluate(() => crypto.randomUUID()),
    },
  })
  if (applied.status() !== 200) throw new Error(await applied.text())
  let notice
  for (let i = 0; i < 50; i++) {
    notice = (await (await page.request.get(base + '/api/inbox')).json()).items.find(
      (item) => item.caseKind === 'repayment',
    )
    if (notice) break
    await page.waitForTimeout(200)
  }
  if (!notice) throw new Error('No case')
  const requestId = await page.evaluate(() => crypto.randomUUID())
  const response = await page.request.post(base + '/api/chat', {
    headers: { accept: 'application/x-ndjson' },
    data: {
      id: requestId,
      focusId: notice.caseId,
      message: 'Kiểm tra khoản ứng này và ví thử giúp tôi',
    },
    timeout: 35000,
  })
  if (response.status() !== 200) throw new Error(await response.text())
  await page.reload()
  await page.setViewportSize({ width: 390, height: 844 })
  const card = page.locator('[data-widget-type="finance.repayment_card"]').last()
  await card.waitFor({ timeout: 15000 })
  await page.locator('[data-widget-type="finance.budget_bar"]').last().waitFor()
  await card.getByRole('button', { name: 'Còn thiếu', exact: true }).waitFor({ state: 'visible' })
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-widget-type="finance.repayment_card"] button')].some(
      (button) => button.textContent === 'Còn thiếu' && !button.disabled,
    ),
  )
  await card.getByText('Đã ghép · 1 khoản', { exact: true }).click()
  if (!(await card.getByText(/Mã tham chiếu:/).count()))
    throw new Error('Transaction source missing')
  // Move the source independently; the old action must conflict and refresh, never silently apply.
  const record = await (await page.request.get(base + '/api/repayments/' + notice.caseId)).json()
  await page.request.post(base + '/api/repayments/' + notice.caseId + '/decision', {
    data: { action: 'later', revision: record.revision },
  })
  await card.getByRole('button', { name: 'Còn thiếu', exact: true }).click()
  await card.getByText(/Hồ sơ đã đổi/).waitFor()
  await page.route('**/api/repayments/' + notice.caseId + '/decision', async (route) => {
    await route.abort()
    await page.unroute('**/api/repayments/' + notice.caseId + '/decision')
  })
  await card.getByRole('button', { name: 'Còn thiếu', exact: true }).click()
  await card.getByText(/Chưa xác nhận được kết quả/).waitFor()
  if (!(await card.getByRole('button', { name: 'Đã nhận đủ', exact: true }).isDisabled()))
    throw new Error('Unknown outcome must lock repeat actions')
  await card.getByRole('button', { name: 'Lấy dữ liệu mới', exact: true }).click()
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-widget-type="finance.repayment_card"] button')].some(
      (button) => button.textContent === 'Đã nhận đủ' && !button.disabled,
    ),
  )
  await card.getByRole('button', { name: 'Đã nhận đủ', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Xác nhận đã nhận đủ', exact: true })
  await dialog.waitFor()
  await dialog.getByRole('button', { name: 'Xác nhận', exact: true }).click()
  await card.getByText('Hồ sơ đã dừng nhắc.', { exact: true }).waitFor()
  const after = await (await page.request.get(base + '/api/repayments/' + notice.caseId)).json()
  if (after.status !== 'settled') throw new Error('Decision not persisted')
  await page.screenshot({ path: 'C:/Users/USER/AppData/Local/Temp/finance-genui-mobile.png' })
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1))
    throw new Error('Mobile overflow')
  if (await page.locator('.finance-forecast').count())
    throw new Error('Legacy and GenUI summary duplicated')
  return {
    result:
      'PASS Home GenUI source refresh, 409 conflict, confirmed direct decision without model, closed state, source details and mobile',
    caseId: notice.caseId,
    requestId,
  }
}
