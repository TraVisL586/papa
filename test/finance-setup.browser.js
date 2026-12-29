/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  const assert = (condition, message) => {
    if (!condition) throw new Error(message)
  }
  await page.context().clearCookies()
  await page.goto('http://127.0.0.1:3089/tai-chinh')
  await page.setViewportSize({ width: 390, height: 844 })
  await page
    .getByRole('heading', { name: 'Bạn chưa thiết lập ví giao dịch thử', exact: true })
    .waitFor()
  await page.getByRole('button', { name: 'Bắt đầu', exact: true }).click()
  await page.getByLabel('Tình huống', { exact: true }).selectOption('pending')
  await page.getByRole('button', { name: 'Nạp bản nháp', exact: true }).click()
  await page
    .getByText('Đã nạp bản nháp. Bạn có thể chỉnh trước khi kích hoạt.', { exact: true })
    .waitFor()
  const read = async () =>
    await (await page.request.get('http://127.0.0.1:3089/api/finance/studio')).json()
  assert((await read()).entries.length === 0, 'Preview must not persist')
  await page
    .getByRole('button', { name: /Chi tiết giao dịch/ })
    .first()
    .click()
  await page
    .getByRole('dialog')
    .getByRole('textbox', { name: 'Ghi chú', exact: true })
    .fill('Bản nháp đã sửa trước kích hoạt')
  await page.getByRole('button', { name: 'Lưu giao dịch', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert((await read()).entries.length === 0, 'Editing draft must not persist')
  await page.getByLabel('Theo dõi ví và nhắc khi có việc cần chú ý', { exact: true }).uncheck()
  await page.getByRole('button', { name: 'Kích hoạt ví', exact: true }).click()
  await page.getByRole('heading', { name: 'Tài chính', exact: true }).waitFor()
  const active = await read()
  assert(
    active.entries.some((row) => row.memo === 'Bản nháp đã sửa trước kích hoạt'),
    'Activation must use edited draft',
  )
  assert(active.monitoringEnabled === false, 'Unchecked consent must remain off')
  assert(
    (await page.getByRole('button', { name: 'Chỉnh sửa', exact: true }).count()) === 0,
    'Activated wallet has no edit entry point',
  )
  assert(
    (await page.getByRole('button', { name: 'Thêm giao dịch', exact: true }).count()) === 0,
    'Activated wallet has no add action',
  )
  const income = active.entries.filter((row) => row.amountVnd > 0).length
  const expense = active.entries.filter((row) => row.amountVnd < 0).length
  await page.getByRole('button', { name: 'Thu', exact: true }).click()
  assert(
    (await page.locator('.finance-wallet-list li').count()) === Math.min(10, income),
    'Income filter shows only incoming transactions',
  )
  await page.getByRole('button', { name: 'Chi', exact: true }).click()
  assert(
    (await page.locator('.finance-wallet-list li').count()) === Math.min(10, expense),
    'Expense filter shows only outgoing transactions',
  )
  await page.getByRole('button', { name: 'Tất cả', exact: true }).click()
  await page
    .getByRole('button', { name: /Xem giao dịch/ })
    .first()
    .click()
  await page.getByRole('heading', { name: 'Chi tiết giao dịch', exact: true }).waitFor()
  assert(
    (await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Lưu giao dịch', exact: true })
      .count()) === 0,
    'Transaction details are read only',
  )
  assert(
    (await page
      .getByRole('dialog')
      .getByRole('textbox', { name: 'Ghi chú', exact: true })
      .getAttribute('readonly')) !== null,
    'Memo cannot be edited after activation',
  )
  await page.getByRole('button', { name: 'Đóng chỉnh sửa', exact: true }).click()
  assert((await read()).revision === active.revision, 'Reading/filtering must not mutate wallet')
  assert(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'No mobile overflow',
  )
  await page.screenshot({
    path: 'C:/Users/USER/AppData/Local/Temp/finance-wallet-readonly-mobile.png',
    fullPage: true,
  })
  await page.reload()
  await page.getByRole('group', { name: 'Lọc thu chi', exact: true }).waitFor()
  await page.goto('http://127.0.0.1:3089/tai-chinh/vi')
  await page.getByRole('group', { name: 'Lọc thu chi', exact: true }).waitFor()
  await page.setViewportSize({ width: 1280, height: 900 })
  assert(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'No desktop overflow',
  )
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Reset ví thử', exact: true }).click()
  await page
    .getByRole('heading', { name: 'Bạn chưa thiết lập ví giao dịch thử', exact: true })
    .waitFor()
  const reset = await read()
  assert(
    reset.setupRequired && reset.balanceVnd === null && reset.entries.length === 0,
    'Reset returns to unconfigured wallet',
  )
  await page.reload()
  await page.getByRole('button', { name: 'Bắt đầu', exact: true }).waitFor()
}
