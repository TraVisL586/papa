/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  const base = await page.evaluate(() => location.origin)
  await page.unrouteAll()
  const conversationId = '24a66fce-9806-443c-87d7-4a39f954b68a'
  const turnId = 'd4fd644b-9f74-4331-a8c9-42391dd454cc'
  const message = 'Tìm nguyên liệu làm flan ở Abby'
  const item = {
    id: 561181,
    sku: 'B12191',
    name: 'Set brownie mini',
    price: 75000,
    quantity: 1,
    online: true,
  }
  const imageUrl = 'https://abby.vn/brownie-fixture.svg'
  await page.route(imageUrl, (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="52" height="52"><rect width="52" height="52" fill="#79513c"/></svg>',
    }),
  )
  const shoppingPath = '/mua-sam?conversation=' + conversationId
  const turn = {
    id: turnId,
    message,
    createdAt: '2026-11-29T00:00:00Z',
    response: {
      answer: 'Đây là kết quả tìm nguyên liệu flan.',
      route: 'shopping',
      actions: [{ kind: 'open-shopping', conversationId }],
      shopping: { revision: 7, products: [item] },
      widgets: [
        {
          domain: 'shopping',
          type: 'shopping.product_suggestions',
          id: 'shopping-test',
          source: 'live',
          version: 7,
          title: 'Kết quả tra sản phẩm Abby',
          data: {
            market: [],
            products: [
              {
                name: item.name,
                sku: item.sku,
                url: null,
                priceVnd: item.price,
                imageUrl,
                online: true,
                proposedQuantity: null,
                stockUpdatedAt: null,
                stock: [{ branch: 'Thủ Đức', label: 'Hết hàng', source: 'simulated' }],
              },
            ],
          },
          hitlActions: [
            {
              id: 'open-shopping',
              kind: 'navigate',
              label: 'Mở Mua sắm',
              variant: 'secondary',
              href: shoppingPath + '&turn=' + turnId,
            },
            {
              id: 'change-branch',
              kind: 'chat_prompt',
              label: 'Tra ở chi nhánh khác',
              mode: 'prefill',
              variant: 'ghost',
              prompt: 'Kiểm tra tồn Abby ở chi nhánh ',
            },
          ],
        },
      ],
    },
  }
  const laterTurn = {
    id: 'e24a7fde-44ac-4994-9a3b-ca0bc314621a',
    message: 'Còn gợi ý nào khác?',
    createdAt: '2026-11-29T00:01:00Z',
    response: { answer: 'Gợi ý ở lượt tiếp theo. '.repeat(100), actions: [] },
  }
  await page.route('**/api/chat?conversationId=*', async (route) => {
    const selected = route.request().url().split('conversationId=')[1]
    await route.fulfill({
      json: {
        turns: selected === conversationId ? [turn, laterTurn] : [],
        scope: 'cart-return-test',
        conversations: [{ id: conversationId, title: message }],
      },
    })
  })

  const home = base + '/?conversation=' + conversationId
  const shopping = base + shoppingPath
  const shoppingTurn = shopping + '&turn=' + turn.id
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto(home)
    const widget = page.locator('.genui-stack')
    const thumbnail = widget.locator('img')
    await thumbnail.waitFor()
    await page.waitForFunction(
      (url) => Array.from(document.images).some((img) => img.src === url && img.naturalWidth > 0),
      imageUrl,
    )
    await widget.getByText('Thủ Đức · Hết hàng').waitFor()
    await widget.getByText('Mô phỏng', { exact: true }).waitFor()
    if (await page.getByRole('button', { name: 'Giỏ Abby', exact: true }).count())
      throw new Error('Home still shows its cart drawer shortcut')
    if (await page.getByRole('link', { name: 'Tiếp tục trong Mua sắm', exact: true }).count())
      throw new Error('Duplicate shopping CTA')
    if (await page.getByRole('button', { name: 'Thêm B12191 vào giỏ' }).count())
      throw new Error('Home can still add items')
    await widget.getByRole('button', { name: 'Tra ở chi nhánh khác' }).click()
    if (
      !(await page.getByRole('textbox', { name: 'Nhắn PAPA' }).inputValue()).includes(
        'Kiểm tra tồn Abby ở chi nhánh',
      )
    ) {
      throw new Error('Shopping prompt did not prefill composer')
    }
    await widget.getByRole('link', { name: 'Mở Mua sắm', exact: true }).click()
    await page.waitForURL(shoppingTurn)
    const shoppingText = page.locator('.shopping .chat-welcome')
    if ((await shoppingText.evaluate((node) => getComputedStyle(node).fontSize)) !== '14.5px') {
      throw new Error('Shopping chat text did not use the compact font size')
    }
    const shoppingLog = page.getByRole('log', { name: 'Lịch sử trò chuyện' })
    await shoppingLog.getByText(turn.response.answer, { exact: true }).waitFor()
    const handedOff = shoppingLog.locator('[data-widget-id="shopping-test"]')
    await handedOff.getByRole('heading', { name: 'Kết quả tra sản phẩm Abby' }).waitFor()
    await page.waitForFunction(
      (id) => document.activeElement?.id === 'shopping-turn-' + id,
      turn.id,
    )
    await handedOff.getByText('Thủ Đức · Hết hàng', { exact: true }).waitFor()
    await handedOff.locator('img').waitFor()
    if (await shoppingLog.getByRole('link', { name: 'Mở Mua sắm', exact: true }).count())
      throw new Error('Shopping displays a link back to itself')
    await handedOff.getByRole('button', { name: 'Tra ở chi nhánh khác' }).click()
    if (
      !(await page.getByRole('textbox', { name: 'Tin nhắn' }).inputValue()).includes(
        'Kiểm tra tồn Abby ở chi nhánh',
      )
    ) {
      throw new Error('Shopping widget did not prefill the Shopping composer')
    }
    await shoppingLog.getByText('Thao tác với sản phẩm Abby', { exact: true }).click()
    await shoppingLog.getByRole('button', { name: 'Thêm B12191 vào giỏ' }).waitFor()
    if (width === 390) await page.getByRole('button', { name: 'Giỏ hàng' }).click()
    await page.reload()
    await page.locator('main.shopping').waitFor()
    if (width === 390) await page.getByRole('button', { name: 'Trò chuyện', exact: true }).click()
    await page.getByRole('link', { name: 'Mở ở Trợ lý' }).click()
    await page.waitForURL(home)
    await page.locator('p.turn.user').filter({ hasText: message }).waitFor()
  }
  const paymentId = '8be25978-cbd9-47c0-8cff-7aec4ffbb67c'
  await page.route('**/api/shopping?conversation=*', (route) =>
    route.fulfill({ json: { revision: 7, plan: null, catalogItems: [item] } }),
  )
  await page.route('**/api/payments/config', (route) =>
    route.fulfill({ json: { shoppingAvailable: true } }),
  )
  await page.route('**/api/wallet', (route) => route.fulfill({ json: { balanceVnd: 500000 } }))
  let result = 'success'
  await page.route('**/api/payments/checkout', (route) =>
    route.fulfill({
      json: {
        paymentId,
        checkoutUrl: base + '/thanh-toan/' + paymentId + '?result=' + result,
      },
    }),
  )
  await page.route('**/api/payments/' + paymentId, (route) =>
    route.fulfill({
      json: {
        paymentId,
        status: result === 'success' ? 'paid' : 'cancelled',
        caseKind: 'shopping',
        description: 'Giỏ Abby thử',
        amountVnd: 75000,
        walletApplied: result === 'success',
      },
    }),
  )
  for (const outcome of ['success', 'cancelled']) {
    result = outcome
    await page.goto(shopping + '#gio')
    await page.getByRole('button', { name: 'Giỏ hàng' }).click()
    const checkout = page.getByRole('region', { name: 'Thanh toán thử giỏ Abby' })
    await checkout.getByText(/^75[.\s]000/).waitFor()
    if (await page.getByText('Tạm tính phần thêm', { exact: true }).count())
      throw new Error('Giỏ một nhóm lặp lại tiền hàng')
    await page.getByRole('button', { name: 'Thanh toán thử', exact: true }).click()
    await page.getByRole('button', { name: 'Xác nhận và mở Stripe' }).click()
    await page.waitForURL('**/thanh-toan/' + paymentId + '?result=' + result)
    await page.getByRole('link', { name: 'Về giỏ nguyên liệu' }).first().click()
    await page.waitForURL(shopping + '#gio')
    await page.getByRole('button', { name: 'Trò chuyện', exact: true }).click()
    await page
      .getByRole('log', { name: 'Lịch sử trò chuyện' })
      .getByText(message, { exact: true })
      .waitFor()
  }
  await page.goto(home + '#gio-home')
  await page.waitForURL(shopping + '#gio')
  await page.locator('#gio').getByRole('heading', { name: 'Giỏ nguyên liệu' }).waitFor()
  return 'PASS giữ nguyên GenUI Mua sắm qua hai trang, ảnh, trả tiếp, thao tác giỏ và đường quay về sau Checkout'
}
