/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  const base = 'http://127.0.0.1:3089'
  await page.goto(base + '/tai-chinh/du-lieu')
  await page.getByRole('button', { name: 'Kích hoạt dữ liệu này', exact: true }).waitFor()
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
  if (!notice) throw new Error('Background case not found')
  await page.goto(base + notice.path)
  await page.setViewportSize({ width: 390, height: 844 })
  const dock = page.getByRole('region', { name: 'Hỏi về hồ sơ đối soát' })
  await dock.waitFor()
  const start = await dock.boundingBox()
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight))
  const end = await dock.boundingBox()
  if (Math.abs(start.y - end.y) > 2 || end.y + end.height > 846)
    throw new Error('Question dock not fixed')
  const outgoing = await page
    .locator('.repayment-expense')
    .evaluate((node) => getComputedStyle(node).color)
  const incoming = await page
    .locator('.repayment-income')
    .first()
    .evaluate((node) => getComputedStyle(node).color)
  if (outgoing === incoming) throw new Error('Income and expense colors indistinguishable')
  await page.locator('.repayment-transactions details').first().locator('summary').click()
  await page.locator('.repayment-reference').first().waitFor()
  if (!(await page.locator('.repayment-reference').first().innerText()).includes('Mã tham chiếu'))
    throw new Error('Source reference missing')
  await page
    .getByLabel('Câu hỏi về hồ sơ', { exact: true })
    .fill('Vì sao khoản này chưa được tính đủ?')
  const begin = Date.now()
  await dock.getByRole('button', { name: 'Gửi', exact: true }).click()
  await dock
    .locator('.repayment-answer')
    .getByText(/200[.,]000/)
    .first()
    .waitFor({ timeout: 20000 })
  const elapsed = Date.now() - begin
  if (elapsed > 16000) throw new Error('Case answer exceeded bounded request window')
  await page.screenshot({ path: 'C:/Users/USER/AppData/Local/Temp/repayment-fixed-question.png' })
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1))
    throw new Error('Mobile page overflow')
  return {
    result:
      'PASS real local case + detailed source refs + income/expense + pinned composer + live answer',
    elapsedMs: elapsed,
    path: notice.path,
  }
}
