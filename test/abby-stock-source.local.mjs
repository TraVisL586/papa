import assert from 'node:assert/strict'
import test from 'node:test'
import { createStockSource, readProductStock } from '../src/backend/modules/shopping/stock.mjs'

test('tồn thử giữ hai SKU mô phỏng và tra Abby cho sản phẩm khác', async (t) => {
  const previous = { PAPA_STOCK_DEMO: process.env.PAPA_STOCK_DEMO, HOST: process.env.HOST }
  process.env.PAPA_STOCK_DEMO = '1'
  process.env.HOST = '127.0.0.1'
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  const branch = 'Thủ Đức'
  const products = [
    { id: 561181, sku: 'B12191', url: 'https://abby.vn/s/brownie-test' },
    { id: 477036, sku: 'B5217', url: 'https://abby.vn/s/trung-ga-test' },
    { id: 123, sku: 'ABBY123', url: 'https://abby.vn/s/real-stock-test' },
    { id: 124, sku: 'ABBY124', url: 'https://abby.vn/s/unavailable-test' },
  ]
  const stock = createStockSource(products.slice(0, 2))
  stock.setFixtures('session', [{ id: products[0].id, branch, quantity: 0 }])
  const [date, time] = new Date(Date.now() + 7 * 60 * 60_000).toISOString().split('T')
  const fetched = t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.pathname === '/s/unavailable-test') return new Response(null, { status: 503 })
    assert.equal(url.href, products[2].url)
    return new Response(`Cập nhật lần cuối: ${date.split('-').reverse().join('/')} ${time.slice(0, 5)}
      <td class="outlet-name">Abby Thủ Đức</td><td class="inventory-status">Chỉ còn 2 sản phẩm</td>`)
  })
  const result = await readProductStock(products, {
    branch,
    source: stock.name,
    readStock: (items, options) => stock.read('session', items, options),
  })
  assert.deepEqual(
    result.map(({ checkedStock: row }) => [row.source, row.outcome, row.quantity, row.sourceError]),
    [
      ['test', 'short', 0, false],
      ['test', 'unknown', null, false],
      ['abby', 'listed', 2, false],
      ['abby', 'unknown', null, true],
    ],
  )
  assert.equal(result[2].checkedStock.watchAvailable, false)
  const observed = await stock.read('session', products, { fresh: true, watch: true })
  assert.deepEqual(observed.get(products[2].id).branches, {})
  assert.equal(fetched.mock.callCount(), 2)
})
