import assert from 'node:assert/strict'
import { evaluateSpend, spendAlert } from '../src/backend/modules/shopping/spend-check.mjs'

const now = new Date('2026-11-24T18:00:00Z')
const view = {
  revision: 8,
  state: { budget: 900_000 },
  plan: { items: [{ price: 350_000, quantity: 2 }] },
  catalogItems: [{ price: 100_000, quantity: 1 }],
}
const electricity = {
  id: 'electricity',
  label: 'Tiền điện',
  amountVnd: 1_800_000,
  dueDate: '2026-11-26',
  paid: false,
}
const water = {
  id: 'water',
  label: 'Tiền nước',
  amountVnd: 2_000_000,
  dueDate: '2026-12-02',
  paid: false,
}
const wallet = { revision: 3, balanceVnd: 4_200_000, bills: [water, electricity] }

const known = evaluateSpend(view, wallet, { feeVnd: 0, now })
assert.equal(known.cartRevision, 8)
assert.equal(known.walletRevision, 3)
assert.equal(known.merchandiseVnd, 800_000)
assert.equal(known.estimated, false)
assert.equal(known.bills.today, '2026-11-25')
assert.equal(known.bills.through, '2026-12-02')
assert.deepEqual(
  known.bills.dueBills.map(({ id, shortfallVnd }) => [id, shortfallVnd]),
  [
    ['electricity', 0],
    ['water', 400_000],
  ],
)
assert.deepEqual(spendAlert(known), {
  budgetShortVnd: null,
  balanceShortVnd: null,
  estimated: false,
  bills: [{ id: 'water', label: 'Tiền nước', dueDate: '2026-12-02', shortfallVnd: 400_000 }],
})

const estimated = evaluateSpend(
  view,
  {
    ...wallet,
    bills: [
      { ...water, dueDate: '2026-12-03' },
      { ...electricity, paid: true },
      { ...electricity, dueDate: null },
      { ...water, amountVnd: null },
    ],
  },
  { now },
)
assert.equal(estimated.feeVnd, null)
assert.equal(estimated.estimated, true)
assert.equal(estimated.budget.status, 'provisional')
assert.equal(estimated.balance.status, 'provisional')
assert.equal(estimated.bills.dueBills.length, 1)
assert.equal(estimated.bills.dueBills[0].status, 'unknown')
assert.equal(estimated.bills.missingDueDate.length, 1)
assert.equal(spendAlert(estimated), null)

const missing = evaluateSpend({ ...view, plan: { items: [{ price: null, quantity: 1 }] } }, null, {
  now,
})
assert.equal(missing.merchandiseVnd, null)
assert.equal(missing.balance.status, 'unknown')
assert.equal(missing.bills.available, false)
assert.equal(known.bills.available, true)
const stalePrices = evaluateSpend({ ...view, sourceUnavailable: true }, wallet, { now })
assert.equal(stalePrices.priceSourceUnavailable, true)
assert.equal(stalePrices.totalVnd, null)
assert.equal(stalePrices.budget.status, 'unknown')
assert.equal(spendAlert(stalePrices), null)
const missingDate = evaluateSpend(
  view,
  { ...wallet, bills: [electricity, { ...water, dueDate: null }] },
  { now, feeVnd: 0 },
)
assert.equal(missingDate.bills.dueBills[0].status, 'provisional')
const zero = evaluateSpend({ ...view, state: { budget: 0 } }, { ...wallet, balanceVnd: 0 }, { now })
assert.equal(zero.budget.shortfallVnd, 800_000)
assert.equal(zero.balance.shortfallVnd, 800_000)
assert.deepEqual(spendAlert(zero), {
  budgetShortVnd: 800_000,
  balanceShortVnd: 800_000,
  estimated: true,
  bills: [],
})
const overflow = evaluateSpend(
  view,
  {
    ...wallet,
    balanceVnd: 0,
    bills: [{ ...electricity, amountVnd: Number.MAX_SAFE_INTEGER }],
  },
  { now },
)
assert.deepEqual(
  [overflow.bills.dueBills[0].status, overflow.bills.dueBills[0].shortfallVnd],
  ['unknown', null],
)
const demoCart = { ...view, plan: { items: [{ price: 200_000, quantity: 1 }] }, catalogItems: [] }
const demoWallet = {
  ...wallet,
  balanceVnd: 500_000,
  bills: [{ ...electricity, amountVnd: 350_000 }],
}
const demoAlert = spendAlert(evaluateSpend(demoCart, demoWallet, { now }))
assert.equal(demoAlert.estimated, true)
assert.equal(demoAlert.bills[0].shortfallVnd, 50_000)
assert.equal(
  spendAlert(evaluateSpend(demoCart, { ...demoWallet, balanceVnd: 550_000 }, { now })),
  null,
)

console.log(
  'PASS spend check · cart and wallet versions · Vietnam date · unknown vs zero fees · demo short by 50,000 VND',
)
