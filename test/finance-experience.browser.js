/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  const base = 'http://127.0.0.1:3089'
  await page.goto(base + '/tai-chinh/du-lieu')
  await page.getByRole('button', { name: 'Kích hoạt dữ liệu này', exact: true }).waitFor()
  if (await page.getByText(/Dán từ Excel|Tải CSV|Xuất CSV/).count())
    throw new Error('CSV UI must be removed')
  const before = await (await page.request.get(base + '/api/finance/studio')).json()
  await page.getByLabel('Tình huống', { exact: true }).selectOption('before-salary')
  const selected = await (await page.request.get(base + '/api/finance/studio')).json()
  if (before.revision !== selected.revision) throw new Error('Selection must not change wallet')
  await page.getByLabel('Ngày dữ liệu', { exact: true }).fill('2026-11-29')
  await page.getByRole('button', { name: 'Kích hoạt dữ liệu này', exact: true }).click()
  await page.getByText('Ví thử đã chuyển sang dữ liệu vừa chọn.', { exact: true }).waitFor()
  const activated = await (await page.request.get(base + '/api/finance/studio')).json()
  if (
    activated.scenarioId !== 'before-salary' ||
    !activated.entries.length ||
    activated.revision <= before.revision
  )
    throw new Error('Activation must save wallet immediately')
  const ref = 'FORM-' + Date.now()
  await page.getByRole('button', { name: 'Thêm giao dịch', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Người / đơn vị', { exact: true }).fill('Cửa hàng kiểm thử')
  await dialog.getByLabel('Số tiền · VND', { exact: true }).fill('10000')
  await dialog.getByLabel('Mã tham chiếu', { exact: true }).fill(ref)
  await dialog.getByLabel('Ghi chú', { exact: true }).fill('Mua đồ dùng')
  await dialog.getByRole('button', { name: 'Lưu giao dịch', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByLabel('Tìm giao dịch', { exact: true }).fill(ref)
  await page
    .getByRole('button', { name: 'Chi tiết giao dịch Cửa hàng kiểm thử', exact: true })
    .click()
  await dialog.getByLabel('Số tiền · VND', { exact: true }).fill('20000')
  await dialog.getByRole('button', { name: 'Lưu giao dịch', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  const saved = await (await page.request.get(base + '/api/finance/studio')).json()
  if (
    saved.entries.find((row) => row.reference === ref)?.amountVnd !== -20000 ||
    saved.balanceVnd !== activated.balanceVnd - 20000
  )
    throw new Error('Form must save amount and recalculate balance')
  await page.setViewportSize({ width: 390, height: 844 })
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1))
    throw new Error('Mobile overflow')
  await page
    .getByRole('button', { name: 'Chi tiết giao dịch Cửa hàng kiểm thử', exact: true })
    .click()
  await dialog.waitFor()
  await page.screenshot({ path: 'C:/Users/USER/AppData/Local/Temp/finance-editor-new.png' })
  await dialog.getByRole('button', { name: 'Đóng chỉnh sửa', exact: true }).click()
  await page.goto(base + '/hop-thu')
  await page.getByRole('heading', { name: 'Hộp thư', exact: true }).waitFor()
  if (await page.getByRole('button', { name: /Tạo tin thử|Hẹn tin/ }).count())
    throw new Error('Debug controls must not appear in inbox')
  await page.screenshot({ path: 'C:/Users/USER/AppData/Local/Temp/finance-inbox-new.png' })
  return 'PASS selection vs activation, single-click save, full add/edit form, recalculated wallet, mobile layout and inbox without debug controls'
}
