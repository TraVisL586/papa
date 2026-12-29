/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  await page.addInitScript(() => {
    const subscription = {
      options: {},
      toJSON: () => ({
        endpoint: 'https://fcm.googleapis.com/fcm/send/fixture',
        keys: { p256dh: 'fixture', auth: 'fixture' },
      }),
    }
    const registration = {
      pushManager: { getSubscription: async () => null, subscribe: async () => subscription },
    }
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        register: async () => registration,
        ready: Promise.resolve(registration),
        addEventListener() {},
        removeEventListener() {},
      },
    })
    Object.defineProperty(window, 'PushManager', { value: function () {} })
    const permission = {
      permission: 'default',
      requestPermission: async () => {
        permission.permission = 'granted'
        return 'granted'
      },
    }
    Object.defineProperty(window, 'Notification', { value: permission })
  })
  let attempts = 0
  const legacy = {
    id: 'legacy',
    sentAt: new Date().toISOString(),
    title: 'Chi sinh hoạt',
    body: 'Bạn đã nhận đủ tiền hoàn chưa?',
    path: '/tai-chinh/doi-soat/old',
    caseKind: 'repayment',
    presentation: {
      subject: 'Ăn uống và sinh hoạt',
      status: 'closed',
      source: 'simulated',
      hidden: true,
      message: 'Chưa có căn cứ cần hoàn',
      actionLabel: 'Xem',
    },
  }
  await page.route('**/api/auth/session', (r) =>
    r.fulfill({
      json: {
        required: false,
        available: true,
        policyComplete: true,
        recentAuthentication: true,
        aiMemoryEnabled: true,
        account: {
          id: 'fixture-user',
          username: 'qa-push',
          email: 'qa@example.test',
          hasPassword: true,
          googleLinked: false,
        },
      },
    }),
  )
  await page.route('**/api/auth/settings', (r) =>
    r.fulfill({ json: { sessions: [], calendarConnected: false, calendarRevocation: null } }),
  )
  await page.route('**/api/inbox', (r) =>
    r.fulfill({ json: { available: true, publicKey: 'B'.repeat(87), items: [legacy] } }),
  )
  await page.route('**/api/inbox/subscriptions', (r) => {
    attempts++
    return r.fulfill({ status: attempts === 1 ? 503 : 204, body: '' })
  })
  await page.route('**/api/inbox/push-status', (r) =>
    r.fulfill({
      json: { configured: true, registered: attempts > 1, devices: attempts > 1 ? 1 : 0 },
    }),
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('http://127.0.0.1:3089/hop-thu')
  await page.locator('.inbox-header').waitFor()
  if (await page.locator('.inbox-message').count())
    throw new Error('Legacy false positive still in main inbox')
  await page.goto('http://127.0.0.1:3089/tai-khoan')
  await page
    .getByText('Chưa bật trên thiết bị này. Bấm bên dưới rồi chọn Cho phép.', { exact: true })
    .waitFor()
  await page.getByRole('button', { name: 'Bật thông báo điện thoại', exact: true }).click()
  await page.getByText(/Chưa bật được push/).waitFor()
  if (await page.getByText(/Đã đăng ký thiết bị với ví này/).count())
    throw new Error('Permission alone must not claim successful registration')
  await page.getByRole('button', { name: 'Bật thông báo điện thoại', exact: true }).click()
  await page
    .getByText(
      'Đã đăng ký thiết bị với ví này. Bạn có thể khóa màn hình hoặc đóng giao diện để thử tin mới.',
      { exact: true },
    )
    .waitFor()
  if (attempts !== 2) throw new Error('Registration retries not observed')
  const manifest = await (
    await page.request.get('http://127.0.0.1:3089/manifest.webmanifest')
  ).json()
  if (manifest.display !== 'standalone') throw new Error('Manifest not served')
  await page.screenshot({ path: 'C:/Users/USER/AppData/Local/Temp/mobile-push-setup.png' })
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1))
    throw new Error('Mobile overflow')
  return 'PASS Chrome setup UI: permission alone insufficient, server failure then retry, server ACK required; PWA manifest served; false legacy notice held. Push API is mocked; not Android delivery.'
}
