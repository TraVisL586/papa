/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  // Run against the local auth, Calendar and geocoder fixtures, never a real calendar.
  const origin = new URL(page.url()).origin
  const check = (condition, detail) => {
    if (!condition) throw new Error(detail)
  }
  const stats = async () => (await page.request.get(origin + '/_qa/stats')).json()
  const run = Date.now().toString(36)
  const go = (contextPage, route) => contextPage.goto(origin + route)
  const password = 'qa-password-' + run
  const registered = new Set()
  async function login(contextPage, username, { keepOnboarding = false } = {}) {
    const mode = registered.has(username) ? 'login' : 'register'
    await contextPage
      .getByRole('tab', { name: mode === 'register' ? 'Đăng ký' : 'Đăng nhập', exact: true })
      .click()
    await contextPage.locator('#papa-username').fill(username)
    await contextPage.locator('#papa-password').fill(password)
    await contextPage
      .getByRole('button', {
        name: mode === 'register' ? 'Tạo tài khoản' : 'Đăng nhập',
        exact: true,
      })
      .click()
    const onboarding = contextPage.getByRole('dialog', { name: 'Thiết lập quyền & kết nối' })
    const mainNav = contextPage.getByRole('navigation', { name: 'Điều hướng chính' })
    if (keepOnboarding) {
      await onboarding.waitFor()
    } else {
      await Promise.race([onboarding.waitFor(), mainNav.waitFor()])
      if (await onboarding.isVisible().catch(() => false)) {
        await onboarding.getByRole('button', { name: 'Để sau', exact: true }).click()
        await onboarding.waitFor({ state: 'hidden' })
      }
      await mainNav.waitFor()
    }
    registered.add(username)
  }
  const nav = (target) =>
    page.getByRole('navigation').getByRole('link', { name: target, exact: true })
  const draft = () =>
    page.locator('[data-widget-type="personal.calendar_diff"], .calendar-draft-card').last()
  const send = (text) =>
    page
      .getByPlaceholder('Nhắn PAPA…')
      .fill(text)
      .then(() => page.getByRole('button', { name: 'Gửi', exact: true }).click())

  await go(page, '/')
  const ownerUsername = 'long-flow-a-' + run
  await login(page, ownerUsername, { keepOnboarding: true })
  const onboardingDialog = page.getByRole('dialog', { name: 'Thiết lập quyền & kết nối' })
  await onboardingDialog.getByRole('heading', { name: '1. Lịch hẹn', exact: true }).waitFor()
  await onboardingDialog.getByRole('heading', { name: '2. Thông báo đẩy', exact: true }).waitFor()
  await onboardingDialog.getByRole('button', { name: 'Hoàn tất', exact: true }).click()
  await onboardingDialog.waitFor({ state: 'hidden' })
  await page.getByRole('navigation', { name: 'Điều hướng chính' }).waitFor()
  await page.reload()
  await page.getByRole('navigation', { name: 'Điều hướng chính' }).waitFor()
  check((await onboardingDialog.count()) === 0, 'Onboarding re-opened after completion')
  const isolated = await page.context().browser().newContext()
  try {
    const other = await isolated.newPage()
    await go(other, '/ca-nhan')
    await login(other, 'long-flow-b-' + run)
    await other.getByRole('heading', { name: 'Lịch của bạn' }).waitFor()
    const calendarBox = other.locator('.calendar-card-shell')
    const addEventBtn = calendarBox.getByRole('button', { name: 'Thêm sự kiện', exact: true })
    await addEventBtn.waitFor()
    check(
      (await addEventBtn.getAttribute('aria-expanded')) === 'false',
      'Add event toggle should start collapsed',
    )
    await addEventBtn.click()
    const closeEventBtn = calendarBox.getByRole('button', { name: 'Đóng', exact: true })
    await closeEventBtn.waitFor()
    check(
      (await closeEventBtn.getAttribute('aria-expanded')) === 'true',
      'Expanded add event toggle did not switch to Đóng',
    )
    await calendarBox.getByRole('button', { name: 'Lưu vào Lịch PAPA', exact: true }).waitFor()
    await closeEventBtn.click()
    await addEventBtn.waitFor()
    await nav('Cá nhân').click()
    check(
      (await nav('Cá nhân').getAttribute('aria-current')) === 'page',
      'Personal navigation has no current-page marker',
    )
    const navStyle = await nav('Cá nhân').evaluate((link) => {
      const { backgroundColor, borderRadius, textDecorationLine } = getComputedStyle(link)
      return { backgroundColor, borderRadius, textDecorationLine }
    })
    check(
      navStyle.backgroundColor === 'rgba(0, 0, 0, 0)' &&
        navStyle.borderRadius === '0px' &&
        navStyle.textDecorationLine.includes('underline'),
      'Current navigation link should be underlined without a filled pill',
    )
    const accountMenu = page
      .getByRole('navigation', { name: 'Điều hướng chính' })
      .getByText('Tài khoản', { exact: true })
    const originalViewport = page.viewportSize()
    await page.setViewportSize({ width: 320, height: 850 })
    await accountMenu.click()
    const menu = await page.locator('.account-menu-panel').boundingBox()
    check(
      menu && menu.x >= 0 && menu.x + menu.width <= 320,
      'Account menu extends outside the mobile viewport',
    )
    const signOutButton = page
      .locator('.account-menu-panel')
      .getByRole('button', { name: 'Đăng xuất', exact: true })
    const signOutTop = await signOutButton.evaluate((button) => {
      const box = button.getBoundingClientRect()
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return Boolean(hit && (hit === button || button.contains(hit)))
    })
    check(signOutTop, 'Account menu Sign out button is occluded by page content')
    await accountMenu.click()
    if (originalViewport) await page.setViewportSize(originalViewport)
    await page.getByRole('button', { name: 'Thiết lập quyền', exact: true }).click()
    await onboardingDialog.waitFor()
    await onboardingDialog.getByRole('button', { name: 'Đóng', exact: true }).click()
    await onboardingDialog.waitFor({ state: 'hidden' })
    await page.getByRole('link', { name: 'Thử luồng Cá nhân' }).click()
    await page.getByRole('heading', { name: 'Kịch bản trải nghiệm trợ lý' }).waitFor()
    const steps = page.locator('.personal-walkthrough > li')
    check((await steps.count()) === 5, 'Missing walkthrough steps')
    await page.getByText('Chưa có chi nhánh ưu tiên.', { exact: false }).waitFor()
    for (const step of await steps.all()) {
      check(
        (await step.locator('button, a[href]').count()) <= 1,
        'A walkthrough step offered multiple actions',
      )
    }
    await page.getByRole('button', { name: 'Thử nhận nhắc hẹn' }).waitFor()
    await page.getByRole('button', { name: 'Mở chat Cá nhân' }).click()
    await page.getByPlaceholder('Nhắn PAPA…').waitFor()

    const before = await stats()
    await send('Ghi lịch “Họp QA Personal” ngày mai từ 14:00 đến 15:00')
    const confirm = draft().getByRole('button', { name: 'Ghi lên Google Calendar' })
    const saveLocal = draft().getByRole('button', { name: 'Lưu vào Lịch PAPA' })
    const connect = page.getByRole('button', { name: 'Kết nối Google Calendar' }).last()
    await connect.waitFor({ timeout: 50_000 })
    await saveLocal.waitFor()
    check((await draft().locator('input').count()) === 0, 'A complete draft showed form fields')
    check((await stats()).write === before.write, 'An unconfirmed draft hit Calendar')
    check((await confirm.count()) === 0, 'An unconnected Calendar offered a write action')

    await page.route('https://accounts.google.com/**', (route) => {
      const oauth = new URL(route.request().url())
      const back = new URL('/api/appointments/calendar/callback', origin)
      back.search = new URLSearchParams({
        state: oauth.searchParams.get('state'),
        code: 'qa-write-' + run,
      })
      return route.fulfill({ status: 302, headers: { location: back.href } })
    })
    await connect.click()
    await page.waitForURL(
      (url) => url.pathname === '/' && url.searchParams.get('calendar') === 'write-connected',
    )
    await confirm.click()
    await draft().getByText('Đã ghi sự kiện vào Google Calendar.').waitFor()
    check(
      (await stats()).write === before.write + 1,
      'One confirmed event must produce one provider call',
    )

    await send('Ghi lịch “Đi khám QA” ngày mai từ 16:00')
    await draft().getByText('Đi khám QA', { exact: true }).waitFor({ timeout: 50_000 })
    check(
      (await draft().getByRole('button').count()) === 0,
      'Incomplete draft offered a write action',
    )
    await send('45 phút')
    await draft()
      .getByRole('button', { name: 'Ghi lên Google Calendar' })
      .waitFor({ timeout: 50_000 })
    await page.getByText('Đã có bản nháp mới ở tin nhắn sau.').waitFor()
    check(
      (await stats()).write === before.write + 1,
      'Replying with a duration wrote an unconfirmed event',
    )

    const beforeGreeting = await stats()
    const start = Date.now()
    await send('hello')
    await page.getByText(/^Chào bạn! (?:Hôm nay|Bạn cần)/).waitFor({ timeout: 3_000 })
    const greetingMs = Date.now() - start
    const afterGreeting = await stats()
    check(
      afterGreeting.homeDecision === beforeGreeting.homeDecision &&
        afterGreeting.calendarReason === beforeGreeting.calendarReason,
      'A standalone greeting called a Gemini decision or Calendar reasoning model',
    )

    await send('Chừa giúp mình từ 10 giờ đến 10 giờ 20 sáng mai để gọi Minh nhé.')
    await draft().getByText('Gọi Minh', { exact: true }).waitFor({ timeout: 50_000 })
    await draft().getByText(/10:20/).waitFor()
    check(
      (await draft().getByRole('button', { name: 'Ghi lên Google Calendar' }).count()) === 1,
      'The indirect draft should offer one confirmation',
    )
    const indirect = await stats()
    check(
      indirect.homeDecision === afterGreeting.homeDecision + 1 &&
        indirect.calendarReason === afterGreeting.calendarReason + 1 &&
        indirect.calendarDraft === afterGreeting.calendarDraft + 1 &&
        indirect.write === afterGreeting.write,
      'The indirect draft must traverse Gemini Decisions, Calendar reasoning and drafting without writing',
    )

    const eventName = 'Họp QA Personal'
    const currentCalendar = await (
      await page.request.get(origin + '/api/appointments/calendar')
    ).json()
    const firstCase = currentCalendar.events.find((event) => event.title === eventName)
    check(firstCase?.casePath, 'Missing calendar case after the event was saved')
    const caseUrl = origin + '/api/appointments/cases/' + firstCase.casePath.split('/').at(-1)
    async function expectSync(match, detail) {
      for (const deadline = Date.now() + 12_000; Date.now() < deadline;) {
        const response = await page.request.get(caseUrl)
        if (response.ok() && match((await response.json()).event)) return
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
      throw new Error(detail)
    }
    await send('Dời lịch “' + eventName + '” sang ngày mai lúc 17:30.')
    const change = draft().getByRole('button', { name: 'Xác nhận đổi trên Google Calendar' })
    await change.waitFor({ timeout: 50_000 })
    await draft()
      .getByText(/Trước · 14:00/)
      .waitFor()
    await draft()
      .getByText(/Sau · 17:30/)
      .waitFor()
    await draft()
      .getByText(/Sau · 18:30/)
      .waitFor()
    check(
      (await draft().getByRole('button').count()) === 1,
      'The diff added another confirmation step',
    )
    check((await draft().locator('input').count()) === 0, 'Rescheduling opened a form')
    check((await stats()).write === before.write + 1, 'The reschedule draft changed Calendar')
    await change.click()
    await draft().getByText('Đã cập nhật sự kiện trên Google Calendar.').waitFor()
    await expectSync(
      (event) => event.startAt.includes('T10:30'),
      'Background refresh did not update the event',
    )

    await send('Hủy lịch “' + eventName + '” giúp mình.')
    const cancel = draft().getByRole('button', { name: 'Xác nhận hủy trên Google Calendar' })
    await cancel.waitFor({ timeout: 50_000 })
    await draft().getByText(eventName, { exact: true }).waitFor()
    check((await stats()).write === before.write + 2, 'The cancel draft changed Calendar')
    await cancel.click()
    await draft().getByText('Đã hủy sự kiện trên Google Calendar.').waitFor()
    await expectSync(
      (event) => event.status === 'cancelled',
      'Background refresh did not close the cancelled event',
    )
    check((await stats()).write === before.write + 3, 'A confirmed action generated extra writes')

    await nav('Cá nhân').click()
    await page.getByText('Hẹn kiểm thử địa chỉ', { exact: true }).first().waitFor()
    const calendar = await (await page.request.get(origin + '/api/appointments/calendar')).json()
    const appointment = calendar.events.find((event) => event.title === 'Hẹn kiểm thử địa chỉ')
    await go(page, appointment.casePath)
    await page
      .locator('[data-widget-type="personal.event_detail"]')
      .getByText('Hẹn kiểm thử địa chỉ', { exact: true })
      .waitFor()
    check(
      (await page.getByRole('link', { name: 'Chỉ đường trên Google Maps' }).count()) === 0,
      'Detail page still shows removed Maps link',
    )
    check(
      (await page.getByRole('link', { name: 'Mở hồ sơ →' }).count()) === 0,
      'Detail page self-links caseRef',
    )
    await go(page, appointment.casePath + '?trong-chat=1')
    const openedCase = page.getByRole('region', { name: 'Cuộc hẹn đang mở' })
    await openedCase.locator('[data-widget-type="personal.event_detail"]').waitFor()
    check(
      (await openedCase.getByRole('heading', { name: 'Nhắc cuộc hẹn' }).count()) === 0,
      'Inline chat case stacked a reminder settings box',
    )
    check(
      (await openedCase.getByRole('heading', { name: /Sửa hoặc hủy/ }).count()) === 0,
      'Inline chat case stacked a calendar edit box',
    )
    await nav('Cá nhân').click()
    await page.getByText('Tùy chọn cá nhân', { exact: true }).click()
    await page.getByRole('button', { name: 'Chỉnh sửa' }).click()
    await page.getByLabel('Tên', { exact: true }).fill('Long QA')
    await page.getByRole('button', { name: 'Lưu hồ sơ' }).click()
    await page.getByText('Đã lưu hồ sơ.').waitFor()
    await other.getByText('Tùy chọn cá nhân', { exact: true }).click()
    await other.getByText('Chưa có tên', { exact: false }).waitFor()
    check(
      (await other.getByText('Long QA', { exact: false }).count()) === 0,
      'Another account received the first profile',
    )

    await nav('Hoạt động nền').click()
    await page.getByRole('heading', { name: 'Hoạt động nền' }).waitFor()
    await page.getByRole('button', { name: 'Làm mới' }).click()
    await page.getByRole('heading', { name: 'Nhắc cuộc hẹn' }).first().waitFor()
    await go(page, '/ca-nhan?source=sample')
    await page.getByRole('button', { name: 'Thử nhận nhắc hẹn' }).click()
    await page.waitForURL((url) => url.pathname === '/' && url.searchParams.has('nhac-thu'))
    await page.getByText('Đã hẹn lời nhắc thử.', { exact: false }).waitFor()
    await page
      .locator('.agent-update [data-widget-type="personal.event_detail"]')
      .first()
      .waitFor({ timeout: 45_000 })
    await nav('Hoạt động nền').click()
    await page.getByRole('heading', { name: 'Nhắc cuộc hẹn' }).first().waitFor()
    await page.getByRole('link', { name: 'Xem tin' }).first().waitFor()
    await go(page, '/hop-thu')
    const reminderLink = page
      .getByRole('link', { name: 'Cuộc hẹn cần bạn quyết định', exact: true })
      .first()
    await reminderLink.waitFor()
    const ownPath = await reminderLink.getAttribute('href')
    check(ownPath, 'The notice must open an appointment')
    const id = ownPath.split('/').at(-1).split('?')[0]
    const hidden = await other.request.get(origin + '/api/appointments/cases/' + id)
    check(hidden.status() === 404, 'Another account could read a case from a notification')
    const noticeCaseLink = ownPath.split('?')[0] + '?trong-chat=1'
    const signedOut = await page.context().browser().newContext()
    try {
      const returning = await signedOut.newPage()
      await go(returning, noticeCaseLink)
      await login(returning, ownerUsername)
      check(
        new URL(returning.url()).pathname === ownPath.split('?')[0] &&
          new URL(returning.url()).searchParams.get('trong-chat') === '1',
        'Sign-in lost the appointment path from the notification',
      )
      const restored = returning.getByRole('region', { name: 'Cuộc hẹn đang mở' })
      await restored
        .getByRole('heading', { name: 'Hẹn thử sắp đến tại Nhà Văn hóa Thanh Niên', exact: true })
        .waitFor()
    } finally {
      await signedOut.close()
    }
    await go(other, noticeCaseLink)
    await other.getByText('Cuộc hẹn không còn mở được trong phiên này.', { exact: true }).waitFor()
    check(
      (await other
        .getByRole('heading', { name: 'Hẹn thử sắp đến tại Nhà Văn hóa Thanh Niên', exact: true })
        .count()) === 0,
      'The notification route displayed a different account’s case',
    )

    const shopping = '/api/shopping'
    const setupCart = async () => {
      const current = await (await page.request.get(origin + shopping)).json()
      const proposed = await page.request.post(origin + shopping, {
        data: {
          revision: current.revision,
          requestId: crypto.randomUUID(),
          mode: 'form',
          message: 'Làm 2 mẻ brownie',
        },
      })
      check(proposed.ok(), 'Could not prepare the test cart')
      const { revision } = await proposed.json()
      const branch = await page.request.post(origin + shopping + '/branch', {
        data: { revision, branch: 'Thủ Đức' },
      })
      check(branch.ok(), 'Could not confirm the branch from the test cart')
      const confirmed = await branch.json()
      const reset = await page.request.post(origin + shopping + '/reset', {
        data: { revision: confirmed.revision },
      })
      check(reset.ok(), 'Could not reset the test cart')
    }
    await setupCart()
    await setupCart()
    await go(page, '/')
    await send('Kiểm tra giỏ Abby giúp mình')
    const preferenceUrl = origin + '/api/appointments/learned-preferences'
    let learned = false
    for (const deadline = Date.now() + 90_000; !learned && Date.now() < deadline;) {
      const response = await page.request.get(preferenceUrl)
      learned = response.ok() && (await response.json()).shoppingBranch === 'Thủ Đức'
      if (!learned) await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
    check(learned, 'The reviewer did not persist the repeated branch choice')
    await nav('Cá nhân').click()
    await page.getByText('Tùy chọn cá nhân', { exact: true }).click()
    await page.getByText('Chi nhánh Abby ưu tiên: Thủ Đức', { exact: true }).waitFor()
    await page.getByText('Từ 2 lần bạn xác nhận chọn chi nhánh.', { exact: true }).waitFor()
    const otherPreference = await (await other.request.get(preferenceUrl)).json()
    check(
      otherPreference.shoppingBranch === null,
      'The learned preference leaked to a second account',
    )

    await go(page, '/ca-nhan/thu-userflow')
    await page.getByText(/Phiên này đã học chi nhánh Thủ Đức/).waitFor()
    await page.getByRole('button', { name: 'Mở chat Mua sắm mới' }).click()
    await page.waitForURL(
      (url) => url.pathname === '/' && url.searchParams.get('mode') === 'shopping',
    )

    const capabilityPath = '**/api/appointments/calendar/capabilities'
    const attentionPath = '**/api/appointments/attention'
    const liveNoticeId = 'd876149c-f912-47a1-a7db-c6581ad41700'
    await other.route(capabilityPath, (route) =>
      route.fulfill({ json: { google: 'read', model: true, voice: true, practice: false } }),
    )
    await other.route(attentionPath, (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: liveNoticeId,
              noticeAt: new Date().toISOString(),
              event: { source: 'google', title: 'Cuộc hẹn cập nhật từ Google' },
            },
          ],
          nextCheckMs: 60_000,
        },
      }),
    )
    await go(other, '/ca-nhan/thu-userflow')
    await other.getByText('Chưa có chi nhánh ưu tiên.', { exact: false }).waitFor()
    check(
      (await other.getByRole('button', { name: 'Mở chat Mua sắm mới' }).count()) === 0,
      'Another account saw a learned action',
    )
    await other.getByText('Google Calendar sau khi cấp quyền ghi', { exact: true }).waitFor()
    const noticeLink = other.getByRole('link', { name: 'Xem cập nhật cuộc hẹn' })
    await noticeLink.waitFor()
    check(
      (await noticeLink.getAttribute('href')) === `/ca-nhan/cuoc-hen/${liveNoticeId}?trong-chat=1`,
      'Live reminder pointed to the wrong appointment',
    )
    check(
      (await other.getByRole('button', { name: 'Thử nhận nhắc hẹn' }).count()) === 0,
      'Production-like guide offered a sample reminder',
    )
    await other.getByRole('link', { name: 'Mở tùy chọn Cá nhân' }).click()
    await other.getByRole('heading', { name: 'Thông tin cá nhân', exact: true }).waitFor()

    await other.unroute(capabilityPath)
    await other.unroute(attentionPath)
    await other.route(capabilityPath, (route) =>
      route.fulfill({
        json: { google: 'unavailable', model: false, voice: false, practice: false },
      }),
    )
    await go(other, '/ca-nhan/thu-userflow')
    await other.getByText('Môi trường này chưa bật mô hình chat.', { exact: false }).waitFor()
    check(
      (await other.getByRole('button', { name: 'Mở chat Cá nhân' }).count()) === 0,
      'Guide offered a disabled agent',
    )

    await go(page, '/')
    const reply = page.waitForResponse(
      (response) => response.url().endsWith('/api/chat') && response.request().method() === 'POST',
    )
    await send('Tìm workshop làm bánh còn chỗ')
    check(
      (await reply).headers()['content-type']?.includes('application/x-ndjson'),
      'Workshop did not use the chat stream',
    )
    const suggestions = page.locator('[data-widget-type="workshop.event_suggestions"]')
    await suggestions.getByText('Workshop làm bánh Brownie QA', { exact: true }).waitFor()
    await page.getByText('Mình tìm thấy workshop làm bánh còn 2 chỗ.', { exact: true }).waitFor()
    await page.reload()
    await suggestions.getByText('Chỉ còn 2 chỗ', { exact: true }).waitFor()
    await suggestions.getByRole('link', { name: 'Mở trang Workshop', exact: true }).click()
    await page.waitForURL((url) => url.pathname === '/workshop')
    await page
      .getByRole('heading', { name: 'Đăng ký thử · Workshop làm bánh Brownie QA', exact: true })
      .waitFor()
    await page.getByLabel(/^Từ khóa sở thích/).fill('gốm thủ công, nhiếp ảnh')
    const preferenceSave = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/workshop/profile') && response.request().method() === 'POST',
    )
    await page.getByRole('button', { name: 'Lưu sở thích & Rà soát ngay' }).click()
    check((await preferenceSave).ok(), 'Could not save explicitly chosen Workshop keywords')
    await go(page, '/ca-nhan?tuy-chon=1#tuy-chon')
    const keywords = page.getByRole('region', { name: 'Từ khóa Workshop bạn đã chọn' })
    await keywords.getByText('gốm thủ công', { exact: true }).waitFor()
    await keywords.getByText('nhiếp ảnh', { exact: true }).waitFor()
    await go(other, '/ca-nhan?tuy-chon=1#tuy-chon')
    await other.getByText('Chưa có từ khóa Workshop.', { exact: true }).waitFor()
    check(
      (await other.getByText('gốm thủ công', { exact: true }).count()) === 0,
      'Workshop keywords appeared in a different account',
    )

    await go(page, appointment.casePath + '?trong-chat=1')
    await page
      .getByRole('region', { name: 'Cuộc hẹn đang mở' })
      .getByRole('heading', { name: appointment.title, exact: true })
      .waitFor()
    const calendarTab = await page.context().newPage()
    try {
      const revoked = await page.request.post(origin + '/_qa/revoke-calendar', {
        data: { fixtureId: 'qa-write-' + run },
      })
      check(revoked.status() === 204, 'Fixture did not revoke Google Calendar')
      await go(calendarTab, '/ca-nhan')
      await calendarTab.getByRole('heading', { name: 'Kết nối lại lịch của bạn' }).waitFor()
      await page.bringToFront()
      await page
        .getByText('Cuộc hẹn không còn mở được trong phiên này.', { exact: true })
        .waitFor({ timeout: 12_000 })
      check(
        (await page.getByRole('heading', { name: appointment.title, exact: true }).count()) === 0,
        'Private appointment still appeared after revocation',
      )
    } finally {
      await calendarTab.close()
    }

    return {
      calendar: 'before/after GenUI and one confirmation per write, with recoverable consent',
      partial: 'chat continuation',
      profile: 'saved and isolated',
      greetingMs,
      indirectDraft:
        'Gemini Decisions, Calendar reasoning and structured draft before any provider write',
      eventDetail: 'pure event detail GenUI widget on detail page and inline chat',
      proactive: 'scheduled run and inbox',
      adaptive: 'two confirmed choices, reviewer and account-scoped preference',
      workshop: 'streamed GenUI card, reload and navigation',
      revocation: 'reconnect prompt and removal of a private case across tabs',
      preferences:
        'confirmed choice count and explicitly saved Workshop keywords stay in their own account',
      noticeLink:
        'same owner returns to the case after sign-in; a different account cannot open it',
      walkthrough: 'five steps, sample and production-like routes, account-specific Adaptive',
    }
  } finally {
    await isolated.close()
  }
}
