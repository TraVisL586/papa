import { z } from 'zod'
import { financeLocalDemoEnabled, financeSandboxEnabled } from '../../platform/demo-mode.ts'
import { transaction } from '../../platform/transaction.mjs'
import { forecastCashflow } from './forecast.mjs'
import { budgetWidget } from './widgets.mjs'
import {
  lockDemoWalletLedger,
  readWalletLedger,
  upsertDemoTransaction,
  WalletLedgerRangeError,
} from './ledger.mjs'

const amount = z.number().int().nonnegative().safe().nullable()
const billEdit = z
  .object({ amountVnd: amount, dueDate: z.string().date().nullable(), paid: z.boolean() })
  .strict()
const walletEdit = z
  .object({
    revision: z.number().int().min(0).max(2_147_483_647),
    balanceVnd: amount,
    bills: z.object({ electricity: billEdit, water: billEdit }).strict(),
  })
  .strict()
const optionalText = z.string().trim().min(1).max(160).nullable().optional()
const transactionEdit = z
  .object({
    id: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[\w.:-]+$/)
      .refine((id) => !id.startsWith('fixture:') && !id.startsWith('stripe:')),
    label: z.string().trim().min(1).max(160),
    amountVnd: z
      .number()
      .int()
      .safe()
      .refine((value) => value !== 0),
    occurredAt: z
      .string()
      .datetime({ offset: true })
      .refine((value) => Number.isFinite(Date.parse(value))),
    status: z.enum(['posted', 'pending']),
    reference: optionalText,
    senderId: optionalText,
    memo: optionalText,
  })
  .strict()

const emptyBill = { amountVnd: null, dueDate: null, paid: false }
const initialWallet = {
  revision: 0,
  balanceVnd: null,
  balanceRecordedAt: null,
  bill: { electricity: emptyBill, water: emptyBill },
  transactions: [],
  pendingIncomingVnd: 0,
}

function walletView(row = initialWallet) {
  const { bill, transactions, ...wallet } = row
  const electricity = bill.electricity ?? bill
  const water = bill.water ?? emptyBill
  return {
    ...wallet,
    currency: 'VND',
    source: 'simulated',
    financeDemoAvailable: financeLocalDemoEnabled(),
    financeSandboxAvailable: financeSandboxEnabled(),
    bills: [
      { id: 'electricity', label: 'Tiền điện', ...electricity },
      { id: 'water', label: 'Tiền nước', ...water },
    ],
    transactions,
    sampleTransactions: transactions
      .filter((entry) => entry.status === 'posted')
      .map(({ id, label, amountVnd, occurredAt }) => ({ id, label, amountVnd, occurredAt })),
  }
}

export async function readWallet(db, recipient) {
  if (!db) return null
  try {
    return walletView(await readWalletLedger(db, recipient))
  } catch (error) {
    if (error.code === '42P01' || error.code === '42703') return null
    throw error
  }
}

async function editWallet(pool, recipient, apply) {
  return transaction(pool, async (client) => {
    await lockDemoWalletLedger(client, recipient)
    return apply(client)
  })
}

/**
 * @param {(client: import('pg').PoolClient, recipient: string, entry: object) => Promise<unknown>} [onTransaction]
 */
export function registerWallet(app, guest, pool, onTransaction, onWalletChange) {
  app.get('/api/wallet/widget', async (request, reply) => {
    const query = z
      .object({
        amountVnd: z.coerce.number().int().safe().nonnegative().default(0),
        days: z.coerce.number().int().min(1).max(30).default(7),
      })
      .strict()
      .safeParse(request.query)
    if (!query.success) return reply.code(400).send()
    const wallet = await readWallet(pool, guest(request, reply))
    if (!wallet) return reply.code(503).send()
    const widget = budgetWidget(wallet, forecastCashflow(wallet, query.data))
    return widget ? { widget } : reply.code(503).send({ error: 'Chưa dựng được thẻ ví.' })
  })
  app.get('/api/wallet', async (request, reply) => {
    const wallet = await readWallet(pool, guest(request, reply))
    return wallet ?? reply.code(503).send({ error: 'Ví thử chưa sẵn sàng trên PostgreSQL.' })
  })

  app.post('/api/wallet/demo', async (request, reply) => {
    const recipient = guest(request, reply)
    if (!pool) return reply.code(503).send({ error: 'Ví thử cần kết nối PostgreSQL.' })
    const edit = walletEdit.safeParse(request.body)
    if (!edit.success)
      return reply.code(400).send({ error: 'Số dư, hóa đơn hoặc phiên bản ví không hợp lệ.' })
    const { revision, balanceVnd, bills } = edit.data
    const params = [recipient, balanceVnd, JSON.stringify(bills)]
    try {
      const { saved, wallet } = await editWallet(pool, recipient, async (client) => {
        const previous = revision === 0 ? undefined : await readWalletLedger(client, recipient)
        const keepSnapshot = previous?.balanceVnd === balanceVnd
        const result =
          revision === 0
            ? await client.query(
                `INSERT INTO wallet_demo_sessions
            (recipient, revision, balance_vnd, balance_recorded_at, balance_revision, bill)
            VALUES ($1, 1, $2::bigint, CASE WHEN $2::bigint IS NOT NULL THEN now() END, 1, $3::jsonb)
            ON CONFLICT (recipient) DO NOTHING`,
                params,
              )
            : await client.query(
                `UPDATE wallet_demo_sessions SET revision = revision + 1, bill = $3::jsonb,
            balance_recorded_at = CASE WHEN $5 THEN balance_recorded_at WHEN $2::bigint IS NULL THEN NULL ELSE now() END,
            balance_vnd = CASE WHEN $5 THEN balance_vnd ELSE $2::bigint END,
            balance_revision = CASE WHEN $5 THEN balance_revision ELSE revision + 1 END
            WHERE recipient = $1 AND revision = $4`,
                [...params, revision, keepSnapshot],
              )
        if (result.rowCount) await onWalletChange?.(client, recipient)
        return {
          saved: Boolean(result.rowCount),
          wallet: walletView(await readWalletLedger(client, recipient)),
        }
      })
      if (saved) return wallet
      return reply.code(409).send({ error: 'Ví đã thay đổi. Bạn xem lại trước khi lưu.', wallet })
    } catch (error) {
      if (error.code === '42P01' || error.code === '42703') {
        return reply.code(503).send({ error: 'Ví thử chưa sẵn sàng trên PostgreSQL.' })
      }
      throw error
    }
  })

  app.post('/api/wallet/demo/transactions', async (request, reply) => {
    if (!financeLocalDemoEnabled()) return reply.code(404).send()
    const recipient = guest(request, reply)
    if (!pool) return reply.code(503).send({ error: 'Ví thử cần kết nối PostgreSQL.' })
    const edit = transactionEdit.safeParse(request.body)
    if (!edit.success) return reply.code(400).send({ error: 'Giao dịch thử không hợp lệ.' })
    if (edit.data.status === 'posted' && Date.parse(edit.data.occurredAt) > Date.now()) {
      return reply
        .code(400)
        .send({ error: 'Thời điểm của giao dịch đã ghi sổ không được muộn hơn hiện tại.' })
    }

    try {
      const result = await editWallet(pool, recipient, async (client) => {
        const { conflict, changed, ...transaction } = await upsertDemoTransaction(
          client,
          recipient,
          edit.data,
        )
        if (conflict) return null
        if (changed) await onTransaction?.(client, recipient, transaction)
        if (changed) await onWalletChange?.(client, recipient)
        return { transaction, wallet: walletView(await readWalletLedger(client, recipient)) }
      })
      return (
        result ?? reply.code(409).send({ error: 'Mã giao dịch này đã được dùng với dữ liệu khác.' })
      )
    } catch (error) {
      if (error instanceof WalletLedgerRangeError) {
        return reply.code(400).send({ error: 'Giao dịch làm tổng số tiền trong ví vượt giới hạn.' })
      }
      if (error.code === '42P01' || error.code === '42703') {
        return reply.code(503).send({ error: 'Sổ giao dịch thử chưa sẵn sàng trên PostgreSQL.' })
      }
      throw error
    }
  })
}
