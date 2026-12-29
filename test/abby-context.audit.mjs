import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'

const base = process.env.D1_TEST_URL || 'http://127.0.0.1:3088'

async function openChat() {
  const opened = await fetch(`${base}/api/shopping`)
  assert.equal(opened.status, 200)
  const cookie = opened.headers.get('set-cookie').split(';')[0]
  let view = await opened.json()
  assert.equal(view.stockSource, 'test', 'Cần chạy local với PAPA_STOCK_DEMO=1')
  return async (message) => {
    const response = await fetch(`${base}/api/shopping`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        message,
        mode: 'chat',
        revision: view.revision,
        requestId: randomUUID(),
      }),
      signal: AbortSignal.timeout(55_000),
    })
    assert.equal(response.status, 200, message)
    view = await response.json()
    return view
  }
}

const makeCart = 'tôi cần Làm 2 mẻ brownie mini, nhà có trứng, ghé Abby Thủ Đức'
const cartLines = (view) => view.plan.items.map(({ sku, quantity }) => [sku, quantity])

test('Giỏ brownie không giới hạn tra flan, tồn đi qua nguồn thử cùng phiên', async () => {
  const send = await openChat()
  const initial = await send(makeCart)
  const result = await send('bánh flan ở thủ đức còn bao nhiêu')
  assert.deepEqual(cartLines(result), cartLines(initial))
  assert.deepEqual(result.state, initial.state)
  const candidates = result.results?.filter((product) => /flan/i.test(product.name)) ?? []
  assert.ok(candidates.length, result.reply)
  assert.ok(
    candidates.every(
      ({ checkedStock }) =>
        checkedStock?.branch === 'Thủ Đức' &&
        checkedStock.source === 'test' &&
        checkedStock.outcome === 'unknown',
    ),
    'Flan chưa có dữ liệu thử. Thẻ phải ghi chưa xác minh tại Thủ Đức.',
  )
  for (const wording of [
    'Bánh flan còn bao nhiêu ở Thủ Đức?',
    'Mình muốn biết bánh flan ở Thủ Đức còn bao nhiêu?',
  ]) {
    const followUp = await send(wording)
    assert.ok(
      followUp.results?.some(
        (product) => /flan/i.test(product.name) && product.checkedStock?.branch === 'Thủ Đức',
      ),
      followUp.reply,
    )
    assert.deepEqual(cartLines(followUp), cartLines(initial))
  }
})

test('Câu hỏi về bánh sau khi chỉ lên một set có thể dùng SKU trong giỏ', async () => {
  const send = await openChat()
  const initial = await send(makeCart)
  const result = await send('bánh ở thủ đức còn không')
  assert.deepEqual(cartLines(result), cartLines(initial))
  assert.equal(result.results?.[0]?.sku, 'B12191', result.reply)
  assert.equal(result.results[0].checkedStock.branch, 'Thủ Đức')
})

test('Câu hỏi đổi chi nhánh giữ SKU vừa thử và dùng nguồn tồn của phiên', async () => {
  const send = await openChat()
  await send('Kiểm tra B12453 ở Thủ Đức còn không?')
  const result = await send('ở Phan Huy Thực thì sao?')
  assert.equal(result.results?.[0]?.sku, 'B12453', result.reply)
  const stock = result.results[0].checkedStock
  assert.deepEqual(
    [stock?.branch, stock?.source, stock?.outcome],
    ['Phan Huy Thực', 'test', 'unknown'],
  )
})

test('Tìm khuôn flan giữ giỏ và không lấy set nguyên liệu làm kết quả thay thế', async () => {
  const send = await openChat()
  const initial = await send(makeCart)
  await send('Kiểm tra B12453 ở Thủ Đức còn không?')
  const result = await send('Tìm thêm khuôn bánh flan, giữ nguyên giỏ brownie')
  assert.deepEqual(cartLines(result), cartLines(initial))
  const products = result.results ?? []
  assert.ok(
    products.every((product) => /khuôn/i.test(product.name)),
    result.reply,
  )
  if (!products.length) assert.match(result.reply, /chưa tìm thấy khuôn bánh flan/i)
})

test('Hỏi giỏ có mấy mẻ chỉ trả dữ kiện của giỏ', async () => {
  const send = await openChat()
  const initial = await send(makeCart)
  const result = await send('Giỏ brownie đang có mấy mẻ?')
  assert.match(result.reply, /2 mẻ/)
  assert.equal(result.results?.length ?? 0, 0)
  assert.deepEqual(cartLines(result), cartLines(initial))
})
