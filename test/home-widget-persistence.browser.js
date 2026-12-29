/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  const base = await page.evaluate(() => location.origin)
  await page.unrouteAll()
  const action = (kind, label) => ({
    id: kind,
    kind: 'api',
    label,
    variant: 'secondary',
    request: { method: 'POST', endpoint: '/api/test/' + kind, body: {}, sessionBound: true },
    onSuccess: { kind },
  })
  const wallet = {
    id: 'finance-persistence',
    domain: 'finance',
    type: 'finance.wallet_overview',
    title: 'Ví ban đầu',
    source: 'simulated',
    version: 1,
    data: {
      balanceVnd: 100000,
      pendingIncomingVnd: 0,
      fromDate: '2026-11-01',
      through: '2026-11-30',
      postedCount: 0,
      incomeVnd: null,
      expenseVnd: null,
      netVnd: null,
    },
    hitlActions: [action('patch_widget', 'Cập nhật ví'), action('replace_widget', 'Thay thẻ ví')],
  }
  const shopping = {
    id: 'shopping-readonly',
    domain: 'shopping',
    type: 'shopping.product_suggestions',
    title: 'Kết quả Abby có thể xem',
    source: 'live',
    version: 1,
    data: { products: [], market: [] },
  }
  let includeShopping = false
  await page.route('**/api/chat?conversationId=*', (route) =>
    route.fulfill({
      json: {
        scope: 'widget-persistence',
        turns: [
          {
            id: 'ac6f8708-7f87-4266-b826-884623424b17',
            message: 'Xem thông tin ví',
            createdAt: '2026-11-30T00:00:00Z',
            response: {
              answer: 'Thông tin bạn yêu cầu.',
              actions: [{ kind: 'open-shopping' }],
              widgets: includeShopping ? [wallet, shopping] : [wallet],
            },
          },
        ],
      },
    }),
  )
  await page.route('**/api/test/patch_widget', (route) =>
    route.fulfill({
      json: {
        patch: { title: 'Ví đã cập nhật', data: { balanceVnd: 250000 } },
      },
    }),
  )
  await page.route('**/api/test/replace_widget', (route) =>
    route.fulfill({
      json: {
        widget: { ...wallet, id: 'finance-replaced', title: 'Thẻ ví thay thế', hitlActions: [] },
      },
    }),
  )

  await page.goto(base + '/')
  const composer = page.getByRole('textbox', { name: 'Nhắn PAPA' })
  const patched = page.getByRole('heading', { name: 'Ví đã cập nhật' })
  await page.getByRole('button', { name: 'Cập nhật ví' }).click()
  await patched.waitFor()
  await composer.fill('Một tin nháp')
  await patched.waitFor({ timeout: 3000 })

  const replaced = page.getByRole('heading', { name: 'Thẻ ví thay thế' })
  await page.getByRole('button', { name: 'Thay thẻ ví' }).click()
  await replaced.waitFor()
  await composer.fill('Một tin nháp khác')
  await replaced.waitFor({ timeout: 3000 })

  includeShopping = true
  await page.reload()
  await page.getByRole('heading', { name: shopping.title }).waitFor({ timeout: 3000 })
  await page.getByRole('link', { name: 'Tiếp tục trong Mua sắm' }).waitFor()
  return 'PASS patch_widget và replace_widget giữ nguyên khi gõ chat, widget Shopping thiếu hitlActions vẫn hiển thị'
}
