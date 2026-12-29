import { z } from 'zod'
import { transaction } from '../../platform/transaction.mjs'
import { upsertDemoTransaction } from './ledger.mjs'

const paymentInput = z
  .object({
    sessionId: z.string().uuid(),
    caseKind: z.string().min(1).max(200),
    caseId: z.string().min(1).max(200),
    paymentId: z.string().uuid(),
    stripeCheckoutSessionId: z.string().regex(/^cs_test_[A-Za-z0-9_]{1,192}$/),
    amountVnd: z.number().int().positive().safe(),
    paidAt: z
      .string()
      .datetime({ offset: true })
      .refine((value) => Number.isFinite(Date.parse(value))),
  })
  .strict()

export async function recordTestPayment(pool, input, onWalletChange) {
  const parsed = paymentInput.safeParse(input)
  if (!parsed.success)
    throw Object.assign(new Error('Dữ kiện thanh toán thử không hợp lệ.'), {
      code: 'invalid_test_payment',
    })
  const payment = parsed.data
  return transaction(pool, async (client) => {
    const {
      rows: [verified],
    } = await client.query(
      `SELECT 1 FROM test_payments
      WHERE id = $1 AND recipient = $2 AND case_kind = $3 AND case_id = $4
        AND stripe_checkout_session_id = $5 AND amount_vnd = $6 AND paid_at = $7
        AND currency = 'vnd' AND status IN ('pending', 'paid')`,
      [
        payment.paymentId,
        payment.sessionId,
        payment.caseKind,
        payment.caseId,
        payment.stripeCheckoutSessionId,
        payment.amountVnd,
        payment.paidAt,
      ],
    )
    if (!verified)
      throw Object.assign(new Error('Khoản thử chưa có dữ kiện thanh toán khớp.'), {
        code: 'payment_mismatch',
      })
    const transactionId = 'stripe:' + payment.paymentId
    const stored = await upsertDemoTransaction(client, payment.sessionId, {
      id: transactionId,
      label: 'Thanh toán Stripe thử',
      amountVnd: -payment.amountVnd,
      occurredAt: payment.paidAt,
      reference: payment.stripeCheckoutSessionId,
      status: 'posted',
    })
    if (stored.conflict)
      throw Object.assign(new Error('Khoản chi đã ghi có dữ kiện khác.'), {
        code: 'payment_mismatch',
      })
    if (stored.changed) await onWalletChange?.(client, payment.sessionId)
    return { transactionId, applied: stored.changed }
  })
}
