import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { resumeVersion } from '../src/backend/modules/shopping/watches.mjs'

const base = process.env.D1_TEST_URL || 'http://127.0.0.1:3072'
const mini = 561181
const egg = 477036
const thuDuc = 'Thủ Đức'
const outlet = 'Nơ Trang Long'

const unknownStock = { id: mini, outcome: 'unknown', quantity: null, label: 'Chưa có dữ liệu' }
const version = (row) => resumeVersion('watch', 'abby', [], { name: thuDuc, details: [row] })
assert.notEqual(version(unknownStock), version({ ...unknownStock, sourceError: true }))
assert.equal(
  version(unknownStock),
  version({ ...unknownStock, updatedAt: new Date().toISOString() }),
)
console.log('PASS stock review version distinguishes a source failure from unknown stock')

async function guest() {
  const created = await fetch(base + '/api/shopping')
  assert.ok(created.ok)
  const cookie = created.headers.get('set-cookie').split(';')[0]
  let view = await created.json()
  assert.equal(view.stockSource, 'test', 'This test requires PAPA_STOCK_DEMO=1')
  async function api(path, body, status = 200) {
    const response = await fetch(base + '/api/' + path, {
      headers: { cookie, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    })
    const text = await response.text()
    assert.equal(response.status, status, path + ' ' + text)
    return text ? JSON.parse(text) : null
  }
  return {
    api,
    get view() {
      return view
    },
    setStock: (...rows) =>
      api(
        'shopping/test-stock',
        rows.map(([branch, id, quantity]) => ({ branch, id, quantity })),
        204,
      ),
    async chat(message, mode = 'form') {
      view = await api('shopping', {
        message,
        mode,
        revision: view.revision,
        requestId: randomUUID(),
      })
      return view
    },
    async apply(proposalId, status = 200, revision = view.revision) {
      const result = await api('shopping/proposals/apply', { revision, proposalId }, status)
      view = status === 200 ? result : result.view
      return result
    },
    async watch() {
      return (await api('shopping/watch', { revision: view.revision })).id
    },
    inbox: async () => (await api('inbox')).items,
    detail: (id, status = 200) => api('shopping/watches/' + id, undefined, status),
    stop: (id) => api('shopping/watches/' + id + '/stop', {}, 204),
  }
}

async function eventual(read, expected, description) {
  for (let tries = 0; tries < 35; tries++) {
    const value = await read()
    if (expected(value)) return value
    await sleep(350)
  }
  assert.fail(description)
}

async function tick(person, id, after, outcome) {
  return eventual(
    () => person.detail(id),
    (view) => view.checkedAt > after && (!outcome || view.observation.outcome === outcome),
    'Worker did not observe ' + outcome,
  )
}

const replay = await guest()
const original = {
  message: 'Làm 2 mẻ brownie mini',
  mode: 'form',
  revision: replay.view.revision,
  requestId: randomUUID(),
}
await replay.api('shopping', original)
const latest = await replay.api('shopping', {
  ...original,
  message: 'Làm 3 mẻ brownie mini',
  revision: original.revision + 1,
  requestId: randomUUID(),
})
assert.equal(latest.state.count, 3)
for (const revision of [original.revision, latest.revision]) {
  const retry = await replay.api('shopping', { ...original, revision })
  assert.equal(retry.revision, latest.revision)
  assert.equal(retry.state.count, 3)
  assert.equal(
    retry.history.filter((turn) => turn.role === 'user' && turn.text === original.message).length,
    1,
  )
}
const reset = await replay.api('shopping/reset', {})
assert.deepEqual((await replay.api('shopping', original)).history, reset.history)
console.log(
  'PASS chat replay · lost response after another turn or reset · no duplicate or cart overwrite',
)

const catalog = await guest()
await catalog.chat('Abby có những set brownie nào?', 'chat')
assert.deepEqual(catalog.view.results.map((item) => item.sku).sort(), ['B11631', 'B12191'])
assert.match(catalog.view.reply, /kiểm tồn ở chi nhánh/i)
assert.equal(catalog.view.history.at(-1).artifact.kind, 'abby-stock-check')
assert.equal(catalog.view.plan, null)
assert.equal(catalog.view.spendAlert, null)
await catalog.chat('Set đó ở Thủ Đức còn không?', 'chat')
assert.match(catalog.view.reply, /kiểm sản phẩm nào ở Abby Thủ Đức/)
assert.equal(catalog.view.history.at(-1).actions.length, 2)
await catalog.setStock([thuDuc, mini, 0])
await catalog.chat('Kiểm tra B12191 ở Thủ Đức còn không?', 'chat')
assert.equal(catalog.view.results[0].sku, 'B12191')
const { branch, quantity, outcome, source } = catalog.view.results[0].checkedStock
assert.deepEqual([branch, quantity, outcome, source], [thuDuc, 0, 'short', 'test'])
await catalog.chat('Set đó ở Thủ Đức còn không?', 'chat')
assert.equal(catalog.view.results[0].checkedStock.outcome, 'short')
await catalog.chat('banh o thu duc con khong', 'chat')
assert.equal(catalog.view.results[0].sku, 'B12191')
assert.equal(catalog.view.results[0].checkedStock.branch, thuDuc)
assert.equal(catalog.view.results[0].checkedStock.outcome, 'short')
assert.equal(catalog.view.plan, null)
await catalog.chat('SKU B12453', 'chat')
assert.equal(catalog.view.results?.[0]?.sku, 'B12453')
await catalog.chat('Ủa tôi ở Quận 7 có chi nhánh nào ko', 'chat')
const localOffer = catalog.view.history.at(-1)
assert.match(localOffer.text, /Phan Huy Thực.*B12453/)
assert.deepEqual(localOffer.actions, ['Kiểm tra Phan Huy Thực', 'Rà thêm chi nhánh'])
await catalog.chat('Ừ, kiểm tra giúp mình', 'chat')
assert.equal(catalog.view.results?.[0]?.sku, 'B12453')
assert.equal(catalog.view.results[0].branchChecks[0].branch, 'Phan Huy Thực')
assert.equal(catalog.view.results[0].branchChecks[0].outcome, 'unknown')
assert.equal(catalog.view.plan, null)
await catalog.chat('Rà thêm chi nhánh', 'chat')
assert.ok(catalog.view.results?.[0]?.branchChecks.length > 1)
assert.equal(catalog.view.results[0].sku, 'B12453')
console.log(
  'PASS flan context · district, natural confirmation, branch scan, SKU stays fixed · unknown branch stock',
)

const approvals = await guest()
await approvals.setStock([thuDuc, mini, 1], [outlet, mini, 3])
const first = await approvals.chat('Làm 2 mẻ brownie mini, nhà có trứng, ghé Thủ Đức')
assert.equal(first.state.branch, thuDuc)
assert.equal(first.plan.branch.outcome, 'short')
assert.equal(first.plan.branch.details[0].sku, 'B12191')
assert.equal(first.plan.branch.details[0].quantity, 1)
assert.equal(first.plan.branch.details[0].required, 2)
assert.equal(first.plan.branch.details[0].missing, 1)
assert.match(first.reply, /Thủ Đức đang thiếu/i)
assert.ok(first.reply.includes(first.plan.items[0].name))
assert.deepEqual(
  first.plan.alternatives.map((x) => x.branch),
  [outlet],
)
const proposal = first.plan.alternatives[0]
assert.equal(proposal.items[0].quantity, 2)
assert.equal(proposal.total, first.plan.total)
await approvals.apply(proposal.id, 409, first.revision - 1)
await approvals.setStock([outlet, mini, 1])
await approvals.apply(proposal.id, 409)
assert.equal(approvals.view.state.branch, thuDuc)
assert.equal(approvals.view.revision, first.revision + 1)
assert.equal(approvals.view.plan.alternatives.length, 0)
await approvals.setStock([outlet, mini, 3])
const refreshed = await approvals.api('shopping/branch', {
  branch: thuDuc,
  revision: approvals.view.revision,
})
const approved = await approvals.apply(proposal.id, 200, refreshed.revision)
assert.equal(
  (await approvals.apply(proposal.id, 200, refreshed.revision)).revision,
  approved.revision,
)
assert.equal(approvals.view.state.branch, outlet)
assert.equal(approvals.view.state.count, 2)
assert.deepEqual(approvals.view.state.pantry, ['egg'])
console.log(
  'PASS proposal · shortage named · whole-cart quantity · stale revision and stock rejected · approved change only',
)

const enough = await guest()
await enough.setStock([thuDuc, mini, 3], [outlet, mini, 3])
await enough.chat('2 mẻ brownie mini, nhà có trứng, ghé Thủ Đức')
const [enoughId, sameId] = await Promise.all([enough.watch(), enough.watch()])
assert.equal(sameId, enoughId)
const baseline = await enough.detail(enoughId)
assert.equal(baseline.observation.outcome, 'listed')
await enough.setStock([outlet, mini, 0])
const unchanged = await tick(enough, enoughId, baseline.checkedAt, 'listed')
assert.equal((await enough.inbox()).length, 0)
await enough.setStock([thuDuc, mini, null])
await tick(enough, enoughId, unchanged.checkedAt, 'unknown')
assert.equal((await enough.inbox()).length, 0)
await enough.setStock([thuDuc, mini, 1])
// No app requests from this session while the worker runs.
await sleep(2500)
const [missing] = await eventual(
  enough.inbox,
  (items) => items.length > 0,
  'Worker did not publish the shortage',
)
assert.equal(missing.title, 'Giỏ Abby đang thiếu hàng')
assert.match(missing.body, /Thủ Đức/)
assert.equal(missing.path, '/gio-theo-doi/' + enoughId)
const missingDetail = await enough.detail(enoughId)
assert.equal(missingDetail.snapshot.plan.items[0].sku, 'B12191')
assert.equal(missingDetail.snapshot.plan.items[0].quantity, 2)
await tick(enough, enoughId, missingDetail.checkedAt, 'short')
assert.equal((await enough.inbox()).length, 1)
const stranger = await guest()
assert.equal((await stranger.inbox()).length, 0)
await stranger.detail(enoughId, 404)
await stranger.api('shopping/watches/' + enoughId + '/resume', { revision: 0 }, 404)
await stranger.api('shopping/watches/' + enoughId + '/stop', {}, 404)
console.log(
  'PASS enough → short · closed-app wait · correct SKU/branch/quantity/deep link · wrong branch, unknown, repeated reads and other guest silent',
)

const recovery = await guest()
await recovery.setStock([thuDuc, mini, 0], [thuDuc, egg, 0])
await recovery.chat('2 mẻ brownie mini, nhà hết trứng, ghé Thủ Đức')
const recoveryId = await recovery.watch()
const initial = await recovery.detail(recoveryId)
assert.equal(initial.observation.details.length, 2)
assert.ok(initial.observation.details.every((item) => item.outcome === 'short'))
assert.equal((await recovery.inbox()).length, 0)
await recovery.setStock([thuDuc, mini, 2])
const [restocked] = await eventual(
  recovery.inbox,
  (items) => items.length > 0,
  'Worker did not publish after price lookup',
)
assert.equal(restocked.title, 'Nguyên liệu trong giỏ đã có lại')
assert.match(restocked.body, /Giỏ vẫn thiếu/i)
assert.match(restocked.body, /trứng/i)
assert.match(restocked.body, /quay lại mua không/i)
assert.equal(restocked.path, '/gio-theo-doi/' + recoveryId)
assert.equal((await recovery.inbox()).length, 1)
await recovery.stop(recoveryId)
await recovery.setStock([thuDuc, egg, 1])
await sleep(3800)
assert.equal((await recovery.inbox()).length, 1)
assert.equal((await recovery.detail(recoveryId)).stopReason, 'stopped')
console.log(
  'PASS initial shortage → recovered · reports remaining item · stopped watch does not send',
)

await enough.api('shopping/branch', { revision: enough.view.revision, branch: 'Văn Quán' })
assert.equal((await enough.detail(enoughId)).stopReason, 'cart_changed')
await enough.setStock([thuDuc, mini, 5])
await sleep(3800)
assert.equal((await enough.inbox()).length, 1)
assert.equal((await enough.detail(enoughId)).current, false)
const approvedWatch = await approvals.watch()
await approvals.chat('3 mẻ')
assert.equal((await approvals.detail(approvedWatch)).stopReason, 'cart_changed')
assert.equal((await approvals.detail(approvedWatch)).snapshot.state.count, 2)
console.log(
  'PASS branch and quantity changes invalidate old schedule · old receipt opens original saved cart',
)

const saved = await approvals.detail(approvedWatch)
assert.equal((await approvals.api('shopping')).state.count, 3)
const endpoint = 'shopping/watches/' + approvedWatch + '/resume'
const request = { revision: saved.revision, reviewedVersion: saved.resumeVersion }
await approvals.api(endpoint, { ...request, revision: saved.revision - 1 }, 409)
assert.equal(
  (await approvals.api(endpoint, { revision: saved.revision }, 409)).resumePreview.version,
  saved.resumeVersion,
)
await approvals.setStock([outlet, mini, 1])
const firstPreview = (await approvals.api(endpoint, request, 409)).resumePreview
assert.equal(firstPreview.branch.details[0].quantity, 1)
assert.equal((await approvals.api('shopping')).revision, saved.revision)
await approvals.setStock([outlet, mini, 0])
const latestPreview = (
  await approvals.api(endpoint, { ...request, reviewedVersion: firstPreview.version }, 409)
).resumePreview
assert.equal(latestPreview.branch.details[0].quantity, 0)
assert.notEqual(latestPreview.version, firstPreview.version)
assert.equal((await approvals.api('shopping')).revision, saved.revision)
const confirmedResume = { ...request, reviewedVersion: latestPreview.version }
const restored = await approvals.api(endpoint, confirmedResume)
assert.equal(restored.state.branch, outlet)
assert.equal(restored.state.count, 2)
assert.deepEqual(restored.state.pantry, ['egg'])
assert.deepEqual(
  restored.plan.items.map(({ sku, quantity }) => [sku, quantity]),
  [['B12191', 2]],
)
assert.equal((await approvals.api(endpoint, request, 409)).view.revision, restored.revision)
assert.equal((await approvals.api(endpoint, confirmedResume)).revision, restored.revision)
console.log(
  'PASS resume · read-only on open · stale revision rejected · stock changes require review · exact saved cart restored once',
)

const single = await guest()
await single.chat('Tìm set brownie, mã B12191', 'chat')
assert.deepEqual(
  single.view.results.map((item) => item.sku),
  ['B12191'],
)
const requestWatch = { sku: 'B12191', branch: thuDuc, quantity: 1, revision: single.view.revision }
await stranger.api('shopping/artifacts/watch', requestWatch, 404)
await single.api('shopping/artifacts/watch', requestWatch, 409)
await single.setStock([thuDuc, mini, 0])
const { id: singleId } = await single.api('shopping/artifacts/watch', requestWatch)
assert.equal((await single.api('shopping/artifacts/watch', requestWatch)).id, singleId)
await single.setStock([outlet, mini, 0])
await single.api(
  'shopping/artifacts/watch',
  { ...requestWatch, branch: outlet, expectedWatchId: null },
  409,
)
assert.equal((await single.api('shopping')).watch.id, singleId)
assert.equal((await single.detail(singleId)).preparation, null)
assert.equal((await single.api('shopping')).catalogItems, undefined)
await single.setStock([thuDuc, mini, 3])
const prepared = await eventual(
  () => single.detail(singleId),
  (value) => value.preparation,
  'Worker did not prepare purchase',
)
const [preparedItem] = prepared.preparation.items
assert.equal(preparedItem.sku, 'B12191')
assert.equal(preparedItem.required, 1)
assert.equal(preparedItem.available, 3)
assert.ok(preparedItem.unitPrice > 0)
assert.equal(prepared.preparation.estimatedTotal, preparedItem.unitPrice)
assert.equal(prepared.preparation.branch, thuDuc)
assert.equal(prepared.preparation.stockSource, 'test')
assert.match((await single.inbox())[0].body, /giá Abby đã kiểm tra/)
assert.equal((await single.api('shopping')).catalogItems, undefined)
await stranger.detail(singleId, 404)
const singleResume = 'shopping/watches/' + singleId + '/resume'
const decision = { revision: prepared.revision, reviewedVersion: prepared.resumeVersion }
const resumed = await single.api(singleResume, decision)
assert.deepEqual(
  resumed.catalogItems.map((item) => [item.sku, item.quantity]),
  [['B12191', 1]],
)
assert.equal(resumed.catalogItems[0].pickupBranch, thuDuc)
assert.equal(resumed.plan, null)
assert.equal((await single.api(singleResume, decision)).revision, resumed.revision)
const checked = await single.api('shopping/spend-check', { revision: resumed.revision })
assert.equal(checked.merchandiseVnd, preparedItem.unitPrice)
assert.equal(checked.cartRevision, resumed.revision)
await single.stop(singleId)
console.log(
  'PASS single-SKU artifact · verified chat scope · one watch · price and stock prepared before notice · resume once · spend check',
)

const wallet = await single.api('wallet')
const today = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Ho_Chi_Minh',
  dateStyle: 'short',
}).format(new Date())
const bill = { amountVnd: 10_000, dueDate: today, paid: false }
const bills = { electricity: bill, water: { amountVnd: null, dueDate: null, paid: true } }
const withBill = await single.api('wallet/demo', {
  revision: wallet.revision,
  balanceVnd: preparedItem.unitPrice,
  bills,
})
const warned = await single.api('shopping')
assert.equal(warned.revision, resumed.revision)
assert.equal(warned.spendAlert.bills[0].id, 'electricity')
assert.equal(warned.spendAlert.bills[0].shortfallVnd, 10_000)
await single.api('wallet/demo', {
  revision: withBill.revision,
  balanceVnd: preparedItem.unitPrice + 20_000,
  bills,
})
assert.equal((await single.api('shopping')).spendAlert, null)
assert.equal((await stranger.api('shopping')).spendAlert, null)
console.log(
  'PASS automatic spend alert · changed wallet, same cart · due bill warned then cleared · no leak to other session',
)
