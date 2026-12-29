/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  const base = await page.evaluate(() => location.origin)
  const conversationId = '24a66fce-9806-443c-87d7-4a39f954b68a'
  const proposalId = 'd4fd644b-9f74-4331-a8c9-42391dd454cc'
  const item = {
    id: 561181,
    sku: 'B12191',
    name: 'Set brownie mini',
    price: 75000,
    quantity: 2,
    online: true,
  }
  let approved = false
  const view = () => ({
    revision: approved ? 8 : 7,
    plan: null,
    activeCartAdditionId: approved ? null : proposalId,
    catalogItems: approved ? [item] : [],
  })
  await page.route('**/api/shopping?conversation=*', (route) => route.fulfill({ json: view() }))
  await page.route('**/api/chat?conversationId=*', (route) =>
    route.fulfill({
      json: {
        turns: [
          {
            message: 'Bỏ giúp mình hai gói vào giỏ.',
            response: {
              answer: 'Bạn kiểm tra hai gói đã chọn nhé.',
              shopping: { cartAddition: { id: proposalId, items: [item] } },
              widgets: [
                {
                  id: 'shopping-pending-test',
                  type: 'shopping.product_suggestions',
                  domain: 'shopping',
                  source: 'live',
                  version: 7,
                  title: 'Sản phẩm đề xuất cho giỏ Abby',
                  data: {
                    market: [],
                    products: [
                      {
                        name: item.name,
                        sku: item.sku,
                        url: null,
                        priceVnd: item.price,
                        online: true,
                        proposedQuantity: item.quantity,
                        stock: [],
                        stockUpdatedAt: null,
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    }),
  )
  await page.route('**/api/shopping/catalog/approve?conversation=*', async (route) => {
    const request = route.request().postDataJSON()
    if (request.revision !== 7 || request.proposalId !== proposalId)
      throw new Error('Duyệt sai phiên bản hoặc đề xuất')
    approved = true
    await route.fulfill({ json: view() })
  })

  await page.setViewportSize({ width: 390, height: 800 })
  await page.goto(base + '/mua-sam?conversation=' + conversationId)
  await page.getByRole('heading', { name: 'Sản phẩm đề xuất cho giỏ Abby' }).waitFor()
  await page.getByRole('button', { name: 'Xem phần chờ xác nhận' }).click()
  const basket = page.locator('#gio')
  const pending = basket.getByRole('region', { name: 'Chờ xác nhận' })
  await pending.getByText('Set brownie mini', { exact: false }).waitFor({ timeout: 5000 })
  if (approved || (await basket.getByText('Sản phẩm thêm từ danh mục').count()))
    throw new Error('Giỏ đổi trước khi duyệt')
  await pending.getByRole('button', { name: 'Xác nhận thêm vào giỏ' }).click()
  await pending.waitFor({ state: 'hidden' })
  await basket.getByText('Số lượng 2', { exact: false }).waitFor()
  await basket.getByText('Đã thêm phần bạn xác nhận vào giỏ PAPA.').waitFor()
  return 'PASS giỏ mobile hiện đề xuất và chỉ thêm 2 gói sau xác nhận'
}
