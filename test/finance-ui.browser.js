/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  const base = 'http://127.0.0.1:3089'
  await page.goto(base + '/tai-chinh')
  await page.getByText('Chỉnh ví và hóa đơn', { exact: true }).click()
  await page.locator('input[name="balance"]').fill('100000')
  await page.locator('input[name="electricity-amount"]').fill('350000')
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(
    new Date(),
  )
  await page.locator('input[name="electricity-due"]').fill(today)
  await page.locator('input[name="water-amount"]').fill('0')
  await page.locator('input[name="water-due"]').fill(today)
  await page.locator('input[name="water-paid"]').check()
  await page.getByRole('button', { name: 'Lưu dữ liệu thử' }).click()
  await page.getByText('Đã lưu ví và hóa đơn thử.', { exact: true }).waitFor()
  const off = page.getByRole('button', { name: 'Tắt theo dõi dòng tiền' })
  if (await off.isVisible()) {
    await off.click()
    await page.getByRole('button', { name: 'Bật theo dõi dòng tiền' }).waitFor()
  }
  await page.getByRole('button', { name: 'Bật theo dõi dòng tiền' }).click()
  await page
    .getByText('Dự kiến thiếu 250.000 ₫ cho các khoản đã biết.', { exact: true })
    .waitFor({ timeout: 20000 })
  await page.getByRole('link', { name: 'Hộp thư', exact: true }).click()
  await page.getByRole('link', { name: 'Bạn cần giữ tiền cho hóa đơn sắp tới' }).first().click()
  if (!page.url().includes('/tai-chinh/dong-tien/'))
    throw new Error('Notice did not open the finance watch')
  await page.getByRole('button', { name: 'Tắt theo dõi dòng tiền' }).click()
  await page.getByText('Đã tắt theo dõi dòng tiền.', { exact: true }).waitFor()
  await page.goto(base + '/')
  const previews = page.getByRole('region', { name: 'Dự báo dòng tiền' })
  // Wait for history to load before counting, then require this turn's new card.
  await page.locator('select[aria-label="Hội thoại"]:enabled').waitFor()
  const discard = page.getByRole('button', { name: 'Bỏ qua', exact: true })
  if (await discard.isVisible()) await discard.click()
  const before = await previews.count()
  await page.getByLabel('Nhắn PAPA', { exact: true }).fill('Xem số dư ví và hóa đơn sắp tới')
  await page.getByRole('button', { name: 'Gửi', exact: true }).click()
  await previews.nth(before).waitFor({ timeout: 35000 })
  await page.getByRole('link', { name: 'Mở ví và hóa đơn' }).last().waitFor()
  console.log(
    'PASS UI: edit wallet/bills → opt in → prepared forecast → inbox deep link → opt out → Home Finance card',
  )
}
