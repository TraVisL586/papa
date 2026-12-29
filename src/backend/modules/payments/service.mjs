import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { transaction } from '../../platform/transaction.mjs'
import { getProductOffers } from '../shopping/abby.mjs'
import { lockCart } from '../shopping/watches.mjs'
import {
  cartCheckoutCaseId,
  consumePaidCart,
  isCartCheckout,
  rememberCartCheckout,
} from '../shopping/cart-checkout.mjs'
import { readWallet } from '../wallet/routes.mjs'

export const SAMPLE_CHECKOUT_CASE = Object.freeze({
  caseKind: 'shopping',
  caseId: 'sample-abby-120k',
  amountVnd: 120_000,
  description: 'Giỏ nguyên liệu Abby mẫu thử (120.000 ₫)',
})

const STRIPE_TEST_SESSION_RE = /^cs_test_[A-Za-z0-9_]{1,192}$/
const UUID_SCHEMA = z.string().uuid()
const CHECKOUT_INPUT_SCHEMA = z
  .object({
    sessionId: UUID_SCHEMA,
    caseKind: z.string().trim().min(1).max(200),
    caseId: z.string().trim().min(1).max(200),
    amountVnd: z.number().int().positive().max(99_999_999),
    description: z.string().trim().min(1).max(200),
  })
  .strict()

export class PaymentServiceError extends Error {
  constructor(statusCode, code, message, path = undefined) {
    super(message)
    this.name = 'PaymentServiceError'
    this.statusCode = statusCode
    this.code = code
    this.path = path
  }
}

/**
 * Resolve and validate the trusted public origin used for Stripe redirect URLs.
 */
export function resolvePublicBaseUrl(rawUrl) {
  const configured = rawUrl ?? process.env.APP_PUBLIC_URL
  const fallback =
    process.env.NODE_ENV !== 'production' ? `http://127.0.0.1:${process.env.PORT || '3000'}` : ''
  const candidate =
    typeof configured === 'string' && configured.trim() ? configured.trim() : fallback
  if (!candidate) {
    throw new PaymentServiceError(
      503,
      'invalid_public_url',
      'Chưa cấu hình APP_PUBLIC_URL hợp lệ để tạo đường dẫn quay lại.',
    )
  }
  let parsed
  try {
    parsed = new URL(candidate)
  } catch {
    throw new PaymentServiceError(
      503,
      'invalid_public_url',
      'APP_PUBLIC_URL không phải URL hợp lệ.',
    )
  }
  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new PaymentServiceError(
      503,
      'invalid_public_url',
      'APP_PUBLIC_URL chỉ chấp nhận http/https và không chứa thông tin đăng nhập hay query.',
    )
  }
  const basePath = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${basePath}`
}

function paymentView(row) {
  return {
    paymentId: row.id,
    caseKind: row.case_kind,
    caseId: row.case_id,
    description: row.description,
    amountVnd: Number(row.amount_vnd),
    currency: String(row.currency ?? 'vnd').toUpperCase(),
    stripeCheckoutSessionId: row.stripe_checkout_session_id ?? null,
    status: row.status,
    walletTransactionId: row.wallet_transaction_id ?? null,
    walletApplied: row.wallet_applied ?? null,
    failureReason: row.failure_reason ?? null,
    paidAt: row.status === 'paid' && row.paid_at ? new Date(row.paid_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    source: 'sandbox',
  }
}

function verifyCompletedSession(payment, session) {
  if (session?.livemode !== false || !STRIPE_TEST_SESSION_RE.test(session?.id ?? '')) {
    return 'invalid_test_mode_session'
  }
  if (!payment.stripe_checkout_session_id || session.id !== payment.stripe_checkout_session_id) {
    return 'session_id_mismatch'
  }
  if (session.client_reference_id !== payment.id || session.metadata?.paymentId !== payment.id) {
    return 'payment_id_mismatch'
  }
  if (session.metadata?.sessionId !== payment.recipient) {
    return 'session_owner_mismatch'
  }
  if (
    session.metadata?.caseKind !== payment.case_kind ||
    session.metadata?.caseId !== payment.case_id
  ) {
    return 'case_mismatch'
  }
  if (String(session.currency ?? '').toLowerCase() !== 'vnd' || payment.currency !== 'vnd') {
    return 'currency_mismatch'
  }
  if (
    !Number.isSafeInteger(session.amount_total) ||
    session.amount_total !== Number(payment.amount_vnd)
  ) {
    return 'amount_mismatch'
  }
  if (session.payment_status !== 'paid') {
    return 'payment_not_paid'
  }
  return null
}

function translateMissingTable(error) {
  if (error?.code === '42P01') {
    return new PaymentServiceError(
      503,
      'payments_table_missing',
      'Bảng thanh toán thử chưa được migrate trên PostgreSQL.',
    )
  }
  return error
}

/**
 * Create payment service coordinating internal test payment records, Stripe Checkout, and wallet callbacks.
 */
export function createPaymentsService({
  pool,
  stripe,
  webhookSecret,
  publicUrl,
  recordTestPayment,
  getRecordTestPayment,
  onPaymentPaid,
  getOnPaymentPaid,
  readOffers = getProductOffers,
  logger,
} = {}) {
  const inflightPayments = new Map()

  async function withPaymentLock(paymentId, action) {
    const existing = inflightPayments.get(paymentId)
    const run = (existing ?? Promise.resolve()).catch(() => {}).then(action)
    inflightPayments.set(paymentId, run)
    try {
      return await run
    } finally {
      if (inflightPayments.get(paymentId) === run) {
        inflightPayments.delete(paymentId)
      }
    }
  }

  const resolveWalletWriter = () => {
    if (typeof getRecordTestPayment === 'function') return getRecordTestPayment()
    return typeof recordTestPayment === 'function' ? recordTestPayment : null
  }

  const resolvePaymentPaidHook = () => {
    if (typeof getOnPaymentPaid === 'function') return getOnPaymentPaid()
    return typeof onPaymentPaid === 'function' ? onPaymentPaid : null
  }

  function requireCheckoutReady() {
    if (!pool) {
      throw new PaymentServiceError(
        503,
        'database_unavailable',
        'Thanh toán thử cần kết nối PostgreSQL.',
      )
    }
    if (!stripe) {
      throw new PaymentServiceError(
        503,
        'stripe_unavailable',
        'Chưa cấu hình Stripe Sandbox Test Mode (STRIPE_SECRET_KEY).',
      )
    }
    return resolvePublicBaseUrl(publicUrl)
  }

  async function saveCheckoutIntent(input, db = pool, shoppingLines = null) {
    requireCheckoutReady()
    const parsed = CHECKOUT_INPUT_SCHEMA.safeParse(input)
    if (!parsed.success) {
      throw new PaymentServiceError(
        400,
        'invalid_checkout_input',
        'Thông tin tạo phiên thanh toán thử không hợp lệ.',
      )
    }
    const { sessionId, caseKind, caseId, amountVnd, description } = parsed.data
    const paymentId = randomUUID()

    try {
      await db.query(
        `INSERT INTO test_payments (id, recipient, case_kind, case_id, description, amount_vnd, currency, status, shopping_checkout_lines)
         VALUES ($1, $2, $3, $4, $5, $6, 'vnd', 'pending', $7)`,
        [
          paymentId,
          sessionId,
          caseKind,
          caseId,
          description,
          amountVnd,
          shoppingLines && JSON.stringify(shoppingLines),
        ],
      )
    } catch (error) {
      throw translateMissingTable(error)
    }

    return { paymentId, sessionId, caseKind, caseId, amountVnd, description, shoppingLines }
  }

  async function openStripeCheckout(intent) {
    const baseUrl = requireCheckoutReady()
    const { paymentId, sessionId, caseKind, caseId, amountVnd, description, shoppingLines } = intent
    // Old intents keep their original payload when the Stripe request is retried.
    const lines = shoppingLines ?? [{ name: description, unitAmountVnd: amountVnd, quantity: 1 }]
    let session
    try {
      // VND is a zero-decimal currency on Stripe, so unit_amount is passed directly in VND.
      session = await stripe.checkout.sessions.create(
        {
          mode: 'payment',
          client_reference_id: paymentId,
          metadata: {
            paymentId,
            sessionId,
            caseKind,
            caseId,
          },
          line_items: lines.map(({ name, unitAmountVnd, quantity }) => ({
            quantity,
            price_data: {
              currency: 'vnd',
              unit_amount: unitAmountVnd,
              product_data: { name },
            },
          })),
          success_url: `${baseUrl}/thanh-toan/${paymentId}?result=success`,
          cancel_url: `${baseUrl}/thanh-toan/${paymentId}?result=cancelled`,
        },
        { idempotencyKey: 'papa-checkout:' + paymentId },
      )
      if (
        !session ||
        session.livemode !== false ||
        !STRIPE_TEST_SESSION_RE.test(session.id ?? '') ||
        typeof session.url !== 'string' ||
        !session.url
      ) {
        throw new PaymentServiceError(
          502,
          'invalid_stripe_session',
          'Stripe không trả về phiên Checkout Test Mode hợp lệ.',
        )
      }
      await pool.query(
        `UPDATE test_payments SET stripe_checkout_session_id = $2, checkout_url = $3, updated_at = now() WHERE id = $1`,
        [paymentId, session.id, session.url],
      )
    } catch (error) {
      if (error instanceof PaymentServiceError) throw error
      logger?.warn?.({ err: error, paymentId }, 'Failed to create Stripe Checkout session')
      throw new PaymentServiceError(
        502,
        'stripe_checkout_failed',
        'Chưa tạo được phiên thanh toán thử trên Stripe. Bạn có thể thử lại.',
      )
    }

    return {
      paymentId,
      checkoutUrl: session.url,
      stripeCheckoutSessionId: session.id,
      amountVnd,
      currency: 'VND',
      status: 'pending',
      caseKind,
      caseId,
      description,
      source: 'sandbox',
    }
  }

  async function createCheckout(input) {
    return openStripeCheckout(await saveCheckoutIntent(input))
  }

  function recoverStripeCheckout(payment) {
    return openStripeCheckout({
      paymentId: payment.id,
      sessionId: payment.recipient,
      caseKind: payment.case_kind,
      caseId: payment.case_id,
      amountVnd: Number(payment.amount_vnd),
      description: payment.description,
      shoppingLines: payment.shopping_checkout_lines,
    })
  }

  async function createShoppingCheckout({ sessionId, revision, expectedAmountVnd }) {
    requireCheckoutReady()
    if (!webhookSecret || !resolveWalletWriter()) {
      throw new PaymentServiceError(
        503,
        'shopping_checkout_unavailable',
        'Cần webhook Stripe và sổ ví thử để thanh toán giỏ.',
      )
    }
    if (
      !UUID_SCHEMA.safeParse(sessionId).success ||
      !Number.isSafeInteger(revision) ||
      revision < 0
    ) {
      throw new PaymentServiceError(
        400,
        'invalid_shopping_checkout',
        'Phiên bản giỏ hàng không hợp lệ.',
      )
    }

    const intent = await transaction(pool, async (client) => {
      await lockCart(client, sessionId)
      let rows
      try {
        ;({ rows } = await client.query(
          'SELECT conversation FROM shopping_conversations WHERE recipient = $1',
          [sessionId],
        ))
      } catch (error) {
        if (error?.code === '42P01') {
          throw new PaymentServiceError(
            400,
            'empty_cart',
            'Bạn cần có sản phẩm trong giỏ trước khi thanh toán thử.',
          )
        }
        throw error
      }

      const conversation = rows[0]?.conversation
      const view = conversation?.view
      if (!view) {
        throw new PaymentServiceError(
          400,
          'empty_cart',
          'Bạn cần có sản phẩm trong giỏ trước khi thanh toán thử.',
        )
      }
      if (view.revision !== revision) {
        throw new PaymentServiceError(
          409,
          'cart_revision_conflict',
          'Giỏ đã thay đổi. Bạn kiểm lại giỏ mới trước khi thanh toán thử nhé.',
        )
      }
      if (view.sourceUnavailable) {
        throw new PaymentServiceError(
          400,
          'price_source_unavailable',
          'Giá giỏ chưa được cập nhật mới nhất. Bạn tra lại giá trước khi thanh toán thử nhé.',
        )
      }

      const items = [...(view.plan?.items ?? []), ...(view.catalogItems ?? [])]
      if (!items.length) {
        throw new PaymentServiceError(
          400,
          'empty_cart',
          'Bạn cần có sản phẩm trong giỏ trước khi thanh toán thử.',
        )
      }
      if (
        items.some(
          (item) =>
            !Number.isSafeInteger(item?.price) ||
            item.price < 0 ||
            !Number.isSafeInteger(item?.quantity) ||
            item.quantity <= 0,
        )
      ) {
        throw new PaymentServiceError(
          400,
          'incomplete_cart_prices',
          'Giỏ đang có sản phẩm chưa đủ giá để thanh toán thử.',
        )
      }

      const amountVnd = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
      if (!Number.isSafeInteger(amountVnd) || amountVnd <= 0) {
        throw new PaymentServiceError(
          400,
          'invalid_cart_total',
          'Tổng tiền giỏ chưa hợp lệ để thanh toán thử.',
        )
      }

      if (expectedAmountVnd !== amountVnd) {
        throw new PaymentServiceError(
          409,
          'cart_amount_conflict',
          'Tổng tiền khác mức đã xác nhận. Hãy xem lại giỏ trước khi thanh toán.',
        )
      }
      const caseId = cartCheckoutCaseId(view.revision)
      const {
        rows: [prior],
      } = await client.query(
        `SELECT id, stripe_checkout_session_id, checkout_url, status, description, amount_vnd, shopping_checkout_lines
        FROM test_payments WHERE recipient = $1 AND case_kind = 'shopping' AND case_id = $2
          AND status IN ('pending', 'paid') ORDER BY created_at DESC LIMIT 1`,
        [sessionId, caseId],
      )
      if (prior?.status === 'paid') {
        throw new PaymentServiceError(409, 'cart_already_paid', 'Giỏ này đã được thanh toán thử.')
      }
      const wallet = await readWallet(client, sessionId)
      if (wallet?.balanceVnd != null && wallet.balanceVnd < amountVnd) {
        throw new PaymentServiceError(
          409,
          'insufficient_balance',
          'Số dư ví thử chưa đủ để trả giỏ này.',
        )
      }

      if (prior && Number(prior.amount_vnd) !== amountVnd) {
        throw new PaymentServiceError(
          409,
          'cart_amount_conflict',
          'Giá giỏ đã đổi. Hãy hủy phiên thanh toán đang chờ và xem lại giỏ.',
          '/thanh-toan/' + prior.id,
        )
      }
      const {
        rows: [otherCheckout],
      } = await client.query(
        `SELECT id FROM test_payments
        WHERE recipient = $1 AND case_kind = 'shopping' AND case_id LIKE 'shopping-rev-%'
          AND status = 'pending' AND case_id <> $2 LIMIT 1`,
        [sessionId, caseId],
      )
      if (otherCheckout) {
        throw new PaymentServiceError(
          409,
          'another_cart_checkout_pending',
          'Bạn đang có giỏ khác chờ thanh toán thử.',
          '/thanh-toan/' + otherCheckout.id,
        )
      }

      let offers
      try {
        offers = await readOffers([...new Set(items.map((item) => item.id))], { fresh: true })
      } catch {
        throw new PaymentServiceError(
          503,
          'price_source_unavailable',
          'Chưa đọc được giá mới nhất từ Abby. Bạn thử lại sau.',
        )
      }
      const prices = new Map(offers.map((offer) => [offer.id, offer.price]))
      if (
        items.some(
          (item) =>
            !Number.isSafeInteger(prices.get(item.id)) || prices.get(item.id) !== item.price,
        )
      ) {
        throw new PaymentServiceError(
          409,
          'cart_price_changed',
          'Giá Abby đã đổi hoặc chưa xác minh được. Hãy cập nhật giá và kiểm lại tổng trước khi thanh toán.',
          prior ? '/thanh-toan/' + prior.id : undefined,
        )
      }

      if (prior?.checkout_url) {
        return {
          paymentId: prior.id,
          stripeCheckoutSessionId: prior.stripe_checkout_session_id,
          checkoutUrl: prior.checkout_url,
          amountVnd,
          currency: 'VND',
          status: 'pending',
          caseKind: 'shopping',
          caseId,
          description: prior.description,
          source: 'sandbox',
        }
      }
      if (prior)
        return {
          paymentId: prior.id,
          description: prior.description,
          sessionId,
          amountVnd,
          caseKind: 'shopping',
          caseId,
          shoppingLines: prior.shopping_checkout_lines,
        }

      const lines = new Map()
      for (const item of items) {
        const line = lines.get(item.id)
        if (line) line.quantity += item.quantity
        else {
          const name = item.name?.trim() || item.sku || `Sản phẩm Abby ${item.id}`
          lines.set(item.id, {
            name: name.slice(0, 200),
            unitAmountVnd: item.price,
            quantity: item.quantity,
          })
        }
      }
      if (lines.size > 100) {
        throw new PaymentServiceError(
          400,
          'too_many_cart_lines',
          'Thanh toán thử hỗ trợ tối đa 100 dòng sản phẩm. Bạn hãy giảm số món trong giỏ.',
        )
      }

      const rawDescription = view.plan?.dish
        ? `Giỏ Abby · ${view.plan.dish}`
        : `Giỏ nguyên liệu Abby (${items.length} món)`

      const checkout = await saveCheckoutIntent(
        {
          sessionId,
          caseKind: 'shopping',
          caseId,
          amountVnd,
          description: rawDescription.slice(0, 200),
        },
        client,
        [...lines.values()],
      )
      await rememberCartCheckout(client, sessionId, conversation, checkout.paymentId)
      return checkout
    })
    return intent.checkoutUrl ? intent : openStripeCheckout(intent)
  }

  async function createWorkshopCheckout({ sessionId, registrationId }) {
    requireCheckoutReady()
    if (!webhookSecret || !resolveWalletWriter()) {
      throw new PaymentServiceError(
        503,
        'workshop_checkout_unavailable',
        'Cần webhook Stripe và sổ ví thử để thanh toán sự kiện.',
      )
    }
    if (
      !UUID_SCHEMA.safeParse(sessionId).success ||
      !UUID_SCHEMA.safeParse(registrationId).success
    ) {
      throw new PaymentServiceError(
        400,
        'invalid_workshop_checkout',
        'Mã hồ sơ đăng ký sự kiện không hợp lệ.',
      )
    }

    const intent = await transaction(pool, async (client) => {
      let reg
      try {
        const { rows } = await client.query(
          `SELECT * FROM workshop_registrations WHERE id = $1 AND recipient = $2 FOR UPDATE`,
          [registrationId, sessionId],
        )
        reg = rows[0]
      } catch (error) {
        if (error?.code === '42P01') {
          throw new PaymentServiceError(
            503,
            'workshop_table_missing',
            'Bảng sự kiện chưa được migrate trên PostgreSQL.',
          )
        }
        throw error
      }

      if (!reg) {
        throw new PaymentServiceError(
          404,
          'workshop_registration_not_found',
          'Không tìm thấy hồ sơ đăng ký sự kiện thuộc phiên này.',
        )
      }
      if (reg.reconcile_state !== 'synced' || !reg.pretix_order_code) {
        throw new PaymentServiceError(
          409,
          'workshop_needs_reconcile',
          'Hồ sơ chưa đối chiếu xong mã đơn Pretix. Hãy đối chiếu lại trước khi thanh toán.',
          `/workshop/${registrationId}`,
        )
      }
      if (reg.status === 'confirmed') {
        throw new PaymentServiceError(
          409,
          'workshop_already_paid',
          'Đơn sự kiện này đã được xác nhận thanh toán.',
          `/workshop/${registrationId}`,
        )
      }
      if (reg.status !== 'pending') {
        throw new PaymentServiceError(
          409,
          'workshop_not_payable',
          'Đơn sự kiện này đã hủy hoặc hết hạn nên không thể thanh toán.',
          `/workshop/${registrationId}`,
        )
      }

      const amountVnd = Number(reg.amount_vnd)
      if (!Number.isSafeInteger(amountVnd) || amountVnd <= 0) {
        throw new PaymentServiceError(
          400,
          'workshop_free_event',
          'Sự kiện miễn phí không cần thanh toán qua Stripe.',
          `/workshop/${registrationId}`,
        )
      }

      const wallet = await readWallet(client, sessionId)
      if (wallet?.balanceVnd != null && wallet.balanceVnd < amountVnd) {
        throw new PaymentServiceError(
          409,
          'insufficient_balance',
          'Số dư ví thử chưa đủ để thanh toán sự kiện này.',
          `/workshop/${registrationId}`,
        )
      }

      const {
        rows: [prior],
      } = await client.query(
        `SELECT id, stripe_checkout_session_id, checkout_url, status, description, amount_vnd
         FROM test_payments
         WHERE recipient = $1 AND case_kind = 'workshop' AND case_id = $2
           AND status IN ('pending', 'paid')
         ORDER BY created_at DESC LIMIT 1`,
        [sessionId, registrationId],
      )
      if (prior?.status === 'paid') {
        throw new PaymentServiceError(
          409,
          'workshop_already_paid',
          'Đơn sự kiện này đã được thanh toán thử.',
          `/workshop/${registrationId}`,
        )
      }
      if (prior?.checkout_url && Number(prior.amount_vnd) === amountVnd) {
        return {
          paymentId: prior.id,
          stripeCheckoutSessionId: prior.stripe_checkout_session_id,
          checkoutUrl: prior.checkout_url,
          amountVnd,
          currency: 'VND',
          status: 'pending',
          caseKind: 'workshop',
          caseId: registrationId,
          description: prior.description,
          source: 'sandbox',
        }
      }
      if (prior && Number(prior.amount_vnd) === amountVnd) {
        return {
          paymentId: prior.id,
          description: prior.description,
          sessionId,
          amountVnd,
          caseKind: 'workshop',
          caseId: registrationId,
        }
      }

      const description = `Sự kiện · ${reg.event_name}`.slice(0, 200)
      return saveCheckoutIntent(
        {
          sessionId,
          caseKind: 'workshop',
          caseId: registrationId,
          amountVnd,
          description,
        },
        client,
      )
    })

    return intent.checkoutUrl ? intent : openStripeCheckout(intent)
  }

  async function finishPaidPayment(payment, sql, values) {
    if (!isCartCheckout(payment)) return pool.query(sql, values)
    return transaction(pool, async (client) => {
      await lockCart(client, payment.recipient)
      const { rowCount } = await client.query(sql, values)
      if (rowCount) await consumePaidCart(client, payment)
    })
  }

  async function fulfillPaidSession(payment, session, eventCreatedUnix) {
    if (
      payment.status === 'mismatch' ||
      payment.status === 'cancelled' ||
      payment.status === 'expired'
    ) {
      logger?.warn?.(
        { paymentId: payment.id, currentStatus: payment.status },
        'Ignored completed session for terminal non-paid payment',
      )
      return { received: true, paymentId: payment.id, status: payment.status }
    }

    const mismatchReason = verifyCompletedSession(payment, session)
    if (mismatchReason) {
      logger?.warn?.(
        { paymentId: payment.id, mismatchReason },
        'Stripe session payload mismatch; wallet untouched',
      )
      await pool.query(
        `UPDATE test_payments
         SET status = 'mismatch', failure_reason = $2, updated_at = now()
         WHERE id = $1 AND status <> 'paid'`,
        [payment.id, mismatchReason],
      )
      return {
        received: true,
        paymentId: payment.id,
        status: payment.status === 'paid' ? 'paid' : 'mismatch',
        reason: mismatchReason,
      }
    }

    const unixSeconds =
      typeof eventCreatedUnix === 'number'
        ? eventCreatedUnix
        : typeof session.created === 'number'
          ? session.created
          : Math.floor(Date.now() / 1000)
    const candidatePaidAt = new Date(unixSeconds * 1000).toISOString()

    // Pin paid_at in DB first so retries/replays always pass the exact same timestamp to recordTestPayment.
    const {
      rows: [pinned],
    } = await pool.query(
      `UPDATE test_payments
       SET paid_at = COALESCE(paid_at, $2::timestamptz), updated_at = now()
       WHERE id = $1
       RETURNING paid_at`,
      [payment.id, candidatePaidAt],
    )
    const paidAt = new Date(pinned.paid_at).toISOString()
    const walletWriter = resolveWalletWriter()

    if (!walletWriter) {
      await finishPaidPayment(
        payment,
        `UPDATE test_payments
         SET status = 'paid',
             wallet_applied = NULL,
             failure_reason = COALESCE(failure_reason, 'wallet_handler_unavailable'),
             updated_at = now()
         WHERE id = $1`,
        [payment.id],
      )
      return {
        received: true,
        status: 'paid',
        paymentId: payment.id,
        applied: null,
        reason: 'wallet_handler_unavailable',
      }
    }

    try {
      const walletResult = await walletWriter({
        sessionId: payment.recipient,
        caseKind: payment.case_kind,
        caseId: payment.case_id,
        paymentId: payment.id,
        stripeCheckoutSessionId: session.id,
        amountVnd: Number(payment.amount_vnd),
        paidAt,
      })
      const applied = Boolean(walletResult?.applied)
      const transactionId = walletResult?.transactionId ?? null
      await finishPaidPayment(
        payment,
        `UPDATE test_payments
         SET status = 'paid',
             wallet_transaction_id = COALESCE($2, wallet_transaction_id),
             wallet_applied = COALESCE(wallet_applied, false) OR $3,
             failure_reason = NULL,
             updated_at = now()
         WHERE id = $1`,
        [payment.id, transactionId, applied],
      )
      const onPaid = resolvePaymentPaidHook()
      if (onPaid) {
        try {
          await onPaid({
            sessionId: payment.recipient,
            caseKind: payment.case_kind,
            caseId: payment.case_id,
            paymentId: payment.id,
            amountVnd: Number(payment.amount_vnd),
            paidAt,
            applied,
          })
        } catch (hookError) {
          logger?.warn?.(
            { err: hookError, paymentId: payment.id, caseKind: payment.case_kind },
            'Post-payment domain sync failed',
          )
        }
      }
      return { received: true, status: 'paid', paymentId: payment.id, transactionId, applied }
    } catch (error) {
      if (error?.code === 'payment_mismatch' || error?.code === 'invalid_test_payment') {
        logger?.warn?.(
          { err: error, paymentId: payment.id },
          'Wallet rejected test payment with mismatch',
        )
        await pool.query(
          `UPDATE test_payments
           SET status = 'mismatch', failure_reason = $2, updated_at = now()
           WHERE id = $1 AND status <> 'paid'`,
          [payment.id, error.code],
        )
        return { received: true, paymentId: payment.id, status: 'mismatch', reason: error.code }
      }
      if (error?.code === 'insufficient_balance') {
        logger?.warn?.(
          { paymentId: payment.id },
          'Wallet balance insufficient when applying verified test payment',
        )
        await finishPaidPayment(
          payment,
          `UPDATE test_payments
           SET status = 'paid', wallet_applied = false, failure_reason = 'insufficient_balance', updated_at = now()
           WHERE id = $1 AND status <> 'paid'`,
          [payment.id],
        )
        return {
          received: true,
          paymentId: payment.id,
          status: 'paid',
          applied: false,
          reason: 'insufficient_balance',
        }
      }
      logger?.error?.(
        { err: error, paymentId: payment.id },
        'Transient wallet error during Stripe fulfillment',
      )
      throw new PaymentServiceError(
        503,
        'wallet_transient_error',
        'Lỗi tạm thời khi ghi nhận thanh toán vào ví thử.',
      )
    }
  }

  async function readPaymentRow(sessionId, paymentId) {
    const { rows } = await pool
      .query('SELECT * FROM test_payments WHERE id = $1 AND recipient = $2', [paymentId, sessionId])
      .catch((error) => {
        throw translateMissingTable(error)
      })
    return rows[0] ?? null
  }

  async function reconcilePendingRow(initialRow, { strict = false } = {}) {
    if (!initialRow || initialRow.status !== 'pending' || !stripe) {
      return initialRow
    }

    return withPaymentLock(initialRow.id, async () => {
      let current = await readPaymentRow(initialRow.recipient, initialRow.id)
      if (!current || current.status !== 'pending') {
        return current
      }

      let checkoutId = current.stripe_checkout_session_id
      if (!checkoutId) {
        if (!strict) return current
        const recovered = await recoverStripeCheckout(current)
        checkoutId = recovered.stripeCheckoutSessionId
        current = (await readPaymentRow(current.recipient, current.id)) ?? current
      }

      let remote
      try {
        remote = await stripe.checkout.sessions.retrieve(checkoutId)
      } catch (error) {
        logger?.warn?.(
          { err: error, paymentId: current.id },
          'Could not retrieve Stripe Checkout session during reconcile',
        )
        if (strict) {
          throw new PaymentServiceError(
            502,
            'stripe_reconcile_failed',
            'Chưa đối chiếu được trạng thái từ Stripe. Bạn có thể thử lại.',
          )
        }
        return current
      }

      if (remote?.payment_status === 'paid' || remote?.status === 'complete') {
        try {
          await fulfillPaidSession(current, remote, remote.created)
        } catch (error) {
          if (strict) throw error
          logger?.warn?.(
            { err: error, paymentId: current.id },
            'Deferred transient fulfillment error during passive payment read',
          )
        }
        return (await readPaymentRow(current.recipient, current.id)) ?? current
      }

      if (remote?.status === 'expired') {
        const { rows } = await pool.query(
          `UPDATE test_payments
           SET status = 'expired', updated_at = now()
           WHERE id = $1 AND status = 'pending'
           RETURNING *`,
          [current.id],
        )
        return rows[0] ?? (await readPaymentRow(current.recipient, current.id)) ?? current
      }

      return current
    })
  }

  async function handleStripeWebhook(rawBody, signatureHeader) {
    if (!pool) {
      throw new PaymentServiceError(
        503,
        'database_unavailable',
        'Webhook thanh toán thử cần kết nối PostgreSQL.',
      )
    }
    if (!stripe || !webhookSecret) {
      throw new PaymentServiceError(
        503,
        'stripe_webhook_unavailable',
        'Chưa cấu hình Stripe webhook secret.',
      )
    }
    if (
      !Buffer.isBuffer(rawBody) ||
      typeof signatureHeader !== 'string' ||
      !signatureHeader.trim()
    ) {
      throw new PaymentServiceError(
        400,
        'missing_signature',
        'Thiếu chữ ký hoặc raw payload của Stripe webhook.',
      )
    }

    let event
    try {
      event = stripe.webhooks.constructEvent(rawBody, signatureHeader, webhookSecret)
    } catch (error) {
      logger?.warn?.({ err: error }, 'Stripe webhook signature verification failed')
      throw new PaymentServiceError(400, 'invalid_signature', 'Chữ ký webhook Stripe không hợp lệ.')
    }

    if (event.type === 'checkout.session.completed') {
      const session = event.data?.object
      const { rows } = await pool
        .query(
          `SELECT * FROM test_payments
         WHERE stripe_checkout_session_id = $1
            OR id::text = $2
            OR id::text = $3`,
          [
            typeof session?.id === 'string' ? session.id : null,
            typeof session?.client_reference_id === 'string' ? session.client_reference_id : null,
            typeof session?.metadata?.paymentId === 'string' ? session.metadata.paymentId : null,
          ],
        )
        .catch((error) => {
          throw translateMissingTable(error)
        })

      if (rows.length === 0) {
        logger?.warn?.(
          { stripeCheckoutSessionId: session?.id },
          'Received Stripe webhook for unknown test payment',
        )
        return { received: true, ignored: true, reason: 'unknown_payment' }
      }

      if (rows.length > 1) {
        await pool.query(
          `UPDATE test_payments
           SET status = 'mismatch', failure_reason = 'ambiguous_payment_reference', updated_at = now()
           WHERE stripe_checkout_session_id = $1 AND status = 'pending'`,
          [typeof session?.id === 'string' ? session.id : null],
        )
        logger?.warn?.(
          { stripeCheckoutSessionId: session?.id },
          'Ambiguous Stripe checkout webhook references',
        )
        return { received: true, status: 'mismatch', reason: 'ambiguous_payment_reference' }
      }

      const targetId = rows[0].id
      return withPaymentLock(targetId, async () => {
        const {
          rows: [latest],
        } = await pool.query('SELECT * FROM test_payments WHERE id = $1', [targetId])
        if (!latest) {
          return { received: true, ignored: true, reason: 'unknown_payment' }
        }
        return fulfillPaidSession(latest, session, event.created)
      })
    }

    if (event.type === 'checkout.session.expired') {
      const sessionId = typeof event.data?.object?.id === 'string' ? event.data.object.id : null
      const { rows } = await pool
        .query(
          `UPDATE test_payments
         SET status = 'expired', updated_at = now()
         WHERE stripe_checkout_session_id = $1 AND status = 'pending'
         RETURNING id`,
          [sessionId],
        )
        .catch((error) => {
          throw translateMissingTable(error)
        })
      return { received: true, status: 'expired', paymentId: rows[0]?.id ?? null }
    }

    return { received: true, ignored: true, eventType: event.type }
  }

  async function getPaymentForSession(sessionId, paymentId) {
    if (!pool) {
      throw new PaymentServiceError(
        503,
        'database_unavailable',
        'Thanh toán thử cần kết nối PostgreSQL.',
      )
    }
    if (!UUID_SCHEMA.safeParse(sessionId).success || !UUID_SCHEMA.safeParse(paymentId).success) {
      return null
    }
    const row = await readPaymentRow(sessionId, paymentId)
    if (!row) return null
    const synced = await reconcilePendingRow(row, { strict: false })
    return synced ? paymentView(synced) : null
  }

  async function reconcilePaymentForSession(sessionId, paymentId) {
    if (!pool) {
      throw new PaymentServiceError(
        503,
        'database_unavailable',
        'Thanh toán thử cần kết nối PostgreSQL.',
      )
    }
    if (!UUID_SCHEMA.safeParse(sessionId).success || !UUID_SCHEMA.safeParse(paymentId).success) {
      return null
    }
    const row = await readPaymentRow(sessionId, paymentId)
    if (!row) return null
    if (!stripe) {
      throw new PaymentServiceError(
        503,
        'stripe_unavailable',
        'Chưa cấu hình Stripe Sandbox Test Mode (STRIPE_SECRET_KEY).',
      )
    }
    const synced = await reconcilePendingRow(row, { strict: true })
    return synced ? paymentView(synced) : null
  }

  async function cancelPaymentForSession(sessionId, paymentId) {
    if (!pool) {
      throw new PaymentServiceError(
        503,
        'database_unavailable',
        'Thanh toán thử cần kết nối PostgreSQL.',
      )
    }
    if (!UUID_SCHEMA.safeParse(sessionId).success || !UUID_SCHEMA.safeParse(paymentId).success) {
      return null
    }
    const current = await readPaymentRow(sessionId, paymentId)
    if (!current) return null
    if (current.status !== 'pending') return paymentView(current)

    if (!stripe) return paymentView(current)
    let isRemotePaid = false
    try {
      const session = current.stripe_checkout_session_id
      // Resolve the original intent by its idempotency key if the Stripe response was lost.
      const checkoutId = session ?? (await recoverStripeCheckout(current)).stripeCheckoutSessionId
      const remote = await stripe.checkout.sessions.retrieve(checkoutId)
      if (remote?.payment_status === 'paid' || remote?.status === 'complete') {
        isRemotePaid = true
      } else {
        const expired =
          remote?.status === 'open' ? await stripe.checkout.sessions.expire(checkoutId) : remote
        if (expired?.status !== 'expired') return paymentView(current)
      }
    } catch (error) {
      logger?.warn?.(
        { err: error, paymentId },
        'Could not inspect or expire Stripe Checkout session on cancel',
      )
      throw new PaymentServiceError(
        503,
        'stripe_cancel_unconfirmed',
        'Chưa xác nhận được hủy trên Stripe. Bạn có thể thử lại.',
      )
    }

    if (isRemotePaid) {
      const reconciled = await reconcilePendingRow(current, { strict: true })
      return reconciled ? paymentView(reconciled) : null
    }

    const { rows: updated } = await pool.query(
      `UPDATE test_payments
       SET status = 'cancelled', updated_at = now()
       WHERE id = $1 AND recipient = $2 AND status = 'pending'
       RETURNING *`,
      [paymentId, sessionId],
    )
    if (updated[0]) return paymentView(updated[0])
    const refreshed = await readPaymentRow(sessionId, paymentId)
    return refreshed ? paymentView(refreshed) : null
  }

  return {
    createCheckout,
    createShoppingCheckout,
    createWorkshopCheckout,
    handleStripeWebhook,
    getPaymentForSession,
    reconcilePaymentForSession,
    cancelPaymentForSession,
  }
}
