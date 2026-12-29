/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  await page.goto('http://127.0.0.1:3089/tai-chinh/du-lieu')
  await page.getByRole('heading', { name: 'Dữ liệu tài chính', exact: true }).waitFor()
  const source = await (await page.request.get('http://127.0.0.1:3089/api/finance/studio')).json()
  const original =
    source.anchorDate ??
    new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date())
  const changed = original === '2026-11-30' ? '2026-12-01' : '2026-11-30'
  await page.getByText('Số dư & hóa đơn', { exact: true }).click()
  await page.getByLabel('Ngày kiểm tra ví', { exact: true }).fill(changed)
  await page.route('**/api/finance/studio', async (route) => {
    if (route.request().method() === 'POST') {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Ví vừa thay đổi.', latest: source }),
      })
      await page.unroute('**/api/finance/studio')
    } else await route.continue()
  })
  await page.getByRole('button', { name: 'Lưu thay đổi', exact: true }).click()
  await page.getByRole('button', { name: 'Tải lại nguồn', exact: true }).waitFor()
  await page.evaluate(() => {
    window.confirm = () => true
  })
  await page.getByRole('button', { name: 'Tải lại nguồn', exact: true }).click()
  if ((await page.getByLabel('Ngày dữ liệu', { exact: true }).inputValue()) !== original)
    throw new Error('Source date and displayed date diverged after conflict recovery')
  console.log('PASS conflict recovery restores source date in both draft and visible control')
  return 'PASS conflict recovery restores source date in draft and visible control'
}
