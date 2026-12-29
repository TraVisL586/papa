/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  function check(condition, message) {
    if (!condition) throw new Error(message)
  }

  const base = new URL('/', page.url()).href
  const oldChatId = '23d24373-5b67-4c8c-8c67-c31fd6e6659c'
  const oldTitle = 'Hội thoại thử về lịch hẹn'
  const activeMessage = 'Tin mới nhất để kiểm tra chat dài'
  await page.request.get(base + 'api/chat')
  async function send(message, conversationId) {
    const response = await page.request.post(base + 'api/chat', {
      data: { id: crypto.randomUUID(), message, conversationId },
    })
    check(response.ok(), 'Không tạo được dữ liệu thử')
  }
  await send(oldTitle, oldChatId)
  for (let index = 0; index < 12; index++) await send('Tin nhắn thử ' + index)
  await send(activeMessage)

  const trigger = page.getByRole('button', { name: 'Lịch sử chat', exact: true })
  const composer = page.getByRole('textbox', { name: 'Nhắn PAPA' })
  const desktopHistory = page.getByRole('complementary', { name: 'Lịch sử chat' })
  const mobileHistory = page.getByRole('dialog', { name: 'Lịch sử chat' })
  const activeChat = (history) => history.locator('[aria-current="true"]')

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(base)
  await page.getByText(activeMessage, { exact: true }).waitFor()
  await page.waitForFunction(() => document.querySelector('.overview-content').scrollTop > 0)
  check(await trigger.isVisible(), 'Nút lịch sử phải thấy được ở cuối chat dài')
  await composer.fill('Nháp ở hội thoại chính')
  await trigger.click()
  await desktopHistory.getByRole('link', { name: oldTitle }).click()
  await activeChat(desktopHistory).waitFor()
  check(
    (await activeChat(desktopHistory).innerText()) === oldTitle,
    'Desktop phải giữ ngăn mở và đánh dấu chat cũ',
  )
  check((await composer.inputValue()) === '', 'Nháp không được lẫn sang chat khác')

  await composer.fill('Nháp ở hội thoại cũ')
  await desktopHistory.getByRole('link', { name: 'Hội thoại chính' }).click()
  await page.waitForFunction(
    () => document.querySelector('#overview-message').value === 'Nháp ở hội thoại chính',
  )

  await desktopHistory.getByRole('link', { name: oldTitle }).focus()
  await page.setViewportSize({ width: 390, height: 700 })
  await page.waitForFunction(() => document.activeElement?.textContent === 'Lịch sử chat')
  await composer.focus()
  await trigger.evaluate((button) => button.click())
  await mobileHistory.waitFor()
  await page.keyboard.press('Escape')
  await mobileHistory.waitFor({ state: 'hidden' })
  check(
    await trigger.evaluate((button) => document.activeElement === button),
    'Đóng ngăn phải trả focus về nút mở',
  )
  await trigger.click()
  await mobileHistory.getByRole('link', { name: oldTitle }).click()
  await page.waitForFunction(
    () => document.querySelector('#overview-message').value === 'Nháp ở hội thoại cũ',
  )
  await mobileHistory.waitFor({ state: 'hidden' })
  check(
    !(await composer.evaluate((input) => document.activeElement === input)),
    'Chọn chat trên mobile phải giữ bàn phím đóng',
  )
  await trigger.click()
  await mobileHistory.getByRole('button', { name: 'Chat mới' }).click()
  await page.waitForURL(
    (url) =>
      url.searchParams.has('conversation') && url.searchParams.get('conversation') !== oldChatId,
  )
  await mobileHistory.waitFor({ state: 'hidden' })
  check((await composer.inputValue()) === '', 'Chat mới phải có ô nhập trống')

  let continueReply
  const holdReply = new Promise((resolve) => {
    continueReply = resolve
  })
  await page.route('**/api/chat', async (route) => {
    if (route.request().method() === 'POST') await holdReply
    await route.continue()
  })
  await composer.fill('Tin thử trong lúc chờ trả lời')
  await page.getByRole('button', { name: 'Gửi', exact: true }).click()
  try {
    await trigger.click()
    await mobileHistory.getByText('Đợi PAPA trả lời xong để chuyển chat.').waitFor()
    check(
      await mobileHistory.getByRole('button', { name: oldTitle }).isDisabled(),
      'Phải chặn đổi chat khi đang có lượt gửi',
    )
  } finally {
    continueReply()
  }
  await page.waitForFunction(() => {
    const panel = document.querySelector('dialog[open]')
    return panel && !panel.textContent.includes('Đợi PAPA trả lời xong')
  })
  check(
    (await mobileHistory
      .getByRole('button', { name: 'Tin thử trong lúc chờ trả lời' })
      .getAttribute('aria-current')) === 'true',
    'Chat vừa lưu phải hiện trong lịch sử với tên mới',
  )
  return 'PASS lịch sử desktop và web mobile 390 px, focus, nháp và trạng thái đang trả lời'
}
