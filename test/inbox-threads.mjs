import assert from 'node:assert/strict'
import { inboxThreads } from '../src/frontend/src/features/inbox/inbox-model.ts'

const old = {
  id: 'old',
  path: '/tai-chinh/doi-soat/a',
  sentAt: '2026-11-28T08:00:00Z',
  title: 'Nhắc',
  body: 'Tin cũ',
}
const current = {
  ...old,
  id: 'new',
  sentAt: '2026-11-29T08:00:00Z',
  body: 'Tin mới',
  presentation: { status: 'closed' },
}
const separate = {
  ...old,
  id: 'other',
  path: '/tai-chinh/doi-soat/b',
  sentAt: '2026-11-29T07:00:00Z',
}
const input = [old, separate, current]
const result = inboxThreads(input)
assert.equal(result.length, 2)
assert.equal(result[0].item.id, 'new')
assert.equal(result[0].history.length, 2)
assert.deepEqual(
  result[0].history.map((item) => item.id),
  ['new', 'old'],
)
assert.equal(result[1].item.id, 'other')
assert.deepEqual(
  input.map((item) => item.id),
  ['old', 'other', 'new'],
)
assert.deepEqual(inboxThreads([]), [])
console.log(
  'PASS one conversation per case preserves all delivered history and latest current state',
)
