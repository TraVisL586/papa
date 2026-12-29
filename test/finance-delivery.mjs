import assert from 'node:assert/strict'
import { freshNotices } from '../src/frontend/src/features/inbox/notice-delivery.ts'
const one = { id: 'one', path: '/a', caseKind: 'repayment' },
  two = { id: 'two', path: '/b', caseKind: 'repayment' }
assert.deepEqual(freshNotices([one], undefined), [], 'first history load is silent')
assert.deepEqual(freshNotices([one, two], new Set(['one'])), [two])
assert.deepEqual(freshNotices([one], new Set(['one'])), [], 'polling cannot replay')
assert.deepEqual(freshNotices([{ ...one, presentation: { status: 'closed' } }], new Set()), [])
assert.deepEqual(freshNotices([{ ...one, caseKind: 'demo' }], new Set()), [])
assert.equal(
  freshNotices([one, { ...one, id: 'newer' }], new Set()).length,
  1,
  'one interruption per case per batch',
)
console.log('PASS silent baseline, new-only delivery, dedupe, resolved and demo suppression')
