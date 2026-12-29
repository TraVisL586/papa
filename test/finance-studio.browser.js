/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  await page.context().clearCookies()
  await page.goto('http://127.0.0.1:3089/tai-chinh')
  await page.getByRole('button', { name: 'Bắt đầu', exact: true }).click()
  await page.getByLabel('Tình huống', { exact: true }).selectOption('before-salary')
  await page.getByRole('button', { name: 'Nạp bản nháp', exact: true }).click()
  await page
    .getByText('Đã nạp bản nháp. Bạn có thể chỉnh trước khi kích hoạt.', { exact: true })
    .waitFor()
  await page.getByText('Số dư & hóa đơn', { exact: true }).click()
  await page.getByLabel('Số dư sau lịch sử', { exact: true }).fill('1500000')
  await page.getByRole('button', { name: 'Kích hoạt ví và theo dõi', exact: true }).click()
  await page.getByRole('group', { name: 'Lọc thu chi', exact: true }).waitFor()
  await page.getByText('Dự báo và khoản định kỳ', { exact: true }).click()
  await page
    .getByText('Chưa thấy thiếu hụt trong nhánh ước tính từ lịch sử.', { exact: true })
    .waitFor()
  if (await page.getByRole('button', { name: 'Sửa', exact: true }).count())
    throw new Error('Activated wallet must be read only')
}
