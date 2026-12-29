/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  const base = await page.evaluate(() => location.origin)
  await page.unrouteAll()
  const offer = (id, name, price) => ({
    id,
    name,
    price,
    quantity: 1,
    sku: 'B' + id,
    online: true,
    url: 'https://abby.vn',
  })
  let revision = 7
  let recipe = [offer(10, 'Bột cacao', 50000), offer(11, 'Bột mì', 30000)]
  let catalog = [offer(12, 'Đường cát', 20000)]
  const total = (items) => items.reduce((sum, item) => sum + item.quantity * item.price, 0)
  const view = () => ({
    revision,
    state: { count: 1, pantry: [], branch: null },
    plan: {
      dish: 'Brownie',
      unit: 'mẻ',
      fetchedAt: '2026-11-30T05:00:00Z',
      total: total(recipe),
      items: recipe,
    },
    catalogItems: catalog,
    history: [],
  })
  const api = (path) => (url) => url.pathname === `/api/shopping${path}`
  await page.route(api(''), (route) => route.fulfill({ json: view() }))
  await page.route(api('/cart/item'), async (route) => {
    const change = route.request().postDataJSON()
    if (change.revision !== revision) throw new Error('Yêu cầu đổi giỏ sai phiên bản')
    const items = change.section === 'recipe' ? recipe : catalog
    const changed = items.flatMap((item) =>
      item.id !== change.id
        ? [item]
        : change.quantity
          ? [{ ...item, quantity: change.quantity }]
          : [],
    )
    if (change.section === 'recipe') recipe = changed
    else catalog = changed
    revision++
    await route.fulfill({ json: view() })
  })
  await page.route(api('/spend-check'), async (route) => {
    if (route.request().postDataJSON().revision !== revision)
      throw new Error('Kiểm chi chưa dùng giỏ mới')
    await route.fulfill({
      json: {
        cartRevision: revision,
        merchandiseVnd: total([...recipe, ...catalog]),
        balanceVnd: 500000,
        feeVnd: null,
        budget: {},
        balance: {},
        bills: { dueBills: [] },
      },
    })
  })
  const singleCatalogItem = catalog
  catalog = Array.from({ length: 10 }, (_, index) =>
    offer(12 + index, 'Sản phẩm Abby ' + (index + 1), 20000),
  )
  await page.setViewportSize({ width: 1280, height: 780 })
  await page.goto(base + '/mua-sam')
  await page
    .getByRole('button', { name: 'Tăng số lượng Sản phẩm Abby 10', exact: true })
    .waitFor({ state: 'attached' })
  const desktop = await page.evaluate(() => {
    const chat = document.querySelector('.shopping .chat-panel').getBoundingClientRect()
    const basket = document.querySelector('.shopping .basket').getBoundingClientRect()
    const basketBody = document.querySelector('.shopping .basket-body')
    const quantityButton = document.querySelector('.cart-quantity button').getBoundingClientRect()
    return {
      chatWidth: chat.width,
      viewportGap: window.innerHeight - chat.bottom,
      basketWidth: basket.width,
      basketScrolls: basketBody.scrollHeight > basketBody.clientHeight,
      pageScroll: document.documentElement.scrollHeight - window.innerHeight,
      quantityTarget: Math.min(quantityButton.width, quantityButton.height),
    }
  })
  if (
    desktop.chatWidth <= desktop.basketWidth * 2 ||
    desktop.viewportGap > 90 ||
    desktop.basketWidth > 370 ||
    !desktop.basketScrolls ||
    desktop.pageScroll > 2 ||
    desktop.quantityTarget < 44
  ) {
    throw new Error('Bố cục giỏ desktop không đủ gọn ' + JSON.stringify(desktop))
  }
  catalog = singleCatalogItem
  await page.setViewportSize({ width: 390, height: 800 })
  await page.goto(base + '/')
  const nav = page.getByRole('navigation', { name: 'Điều hướng chính' })
  async function openShoppingFromNav() {
    await nav.getByText('Tích hợp', { exact: true }).click()
    await nav.getByRole('link', { name: 'Mua sắm', exact: true }).click()
  }
  await openShoppingFromNav()
  await page.waitForURL(
    (url) => url.pathname === '/mua-sam' && url.hash === '#gio' && Boolean(url.search),
  )
  const conversation = await page.evaluate(() => location.search)
  const basket = page.locator('#gio')
  await basket.getByRole('button', { name: 'Xóa Bột cacao', exact: true }).click()
  await basket
    .getByRole('button', { name: 'Xóa Bột cacao', exact: true })
    .waitFor({ state: 'detached' })
  await basket.getByRole('button', { name: 'Tăng số lượng Đường cát', exact: true }).click()
  await basket.getByText('Số lượng 2', { exact: false }).waitFor()
  await basket.getByRole('button', { name: 'Kiểm chi', exact: true }).click()
  const result = basket.getByRole('status', { name: 'Kết quả kiểm chi' })
  await result.getByText(/70[.\s]000/).waitFor()
  await basket.getByRole('button', { name: 'Giảm số lượng Đường cát', exact: true }).click()
  await result.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Trò chuyện', exact: true }).click()
  await page.waitForURL((url) => url.hash === '#yeu-cau' && url.search === conversation)
  await page.getByRole('heading', { name: 'Trò chuyện với PAPA' }).waitFor()
  await openShoppingFromNav()
  await page.waitForURL((url) => url.hash === '#gio' && url.search === conversation)
  await basket.getByRole('button', { name: 'Kiểm chi', exact: true }).waitFor()
  await page.goto(base + '/#gio')
  await page.waitForURL((url) => url.pathname === '/mua-sam' && url.hash === '#gio')
  await basket.getByRole('button', { name: 'Kiểm chi', exact: true }).waitFor()
  return 'PASS giỏ desktop cuộn riêng và dành chiều cao cho chat; giỏ mobile sửa giỏ, kiểm chi và giữ đúng hội thoại'
}
