import Stripe from 'stripe'
import { recordTestPayment } from '../wallet/payments.mjs'
import { z } from 'zod'
import { createPaymentsService, PaymentServiceError, SAMPLE_CHECKOUT_CASE } from './service.mjs'

const checkoutBodySchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('sample') }).strict(),
  z
    .object({
      mode: z.literal('shopping'),
      revision: z.number().int().nonnegative(),
      expectedAmountVnd: z.number().int().positive().safe(),
    })
    .strict(),
  z.object({ mode: z.literal('workshop'), registrationId: z.string().uuid() }).strict(),
])

function createStripeClient(app, options) {
  if (options.stripe !== undefined) return options.stripe
  const secretKey =
    options.stripeSecretKey !== undefined ? options.stripeSecretKey : process.env.STRIPE_SECRET_KEY
  if (typeof secretKey !== 'string' || !secretKey.trim()) return null
  const trimmed = secretKey.trim()
  // The Stripe CLI gives claimable sandboxes a restricted test key.
  if (!/^(?:sk_test_|rk_test_|rkcs_test_)[A-Za-z0-9_]+$/.test(trimmed)) {
    app.log.warn('Ignoring STRIPE_SECRET_KEY outside the allowed Stripe test key types')
    return null
  }
  return new Stripe(trimmed)
}

function sendError(reply, error, logger) {
  if (error instanceof PaymentServiceError) {
    return reply
      .code(error.statusCode)
      .send({ error: error.message, code: error.code, path: error.path })
  }
  logger?.error?.({ err: error }, 'Unhandled payment route error')
  return reply.code(500).send({ error: 'Có lỗi nội bộ khi xử lý thanh toán thử.' })
}

/**
 * Register Stripe Checkout Test Mode routes and raw-body webhook verification plugin.
 */
export function registerPayments(app, guest, pool, options = {}) {
  const stripe = createStripeClient(app, options)
  const webhookSecret =
    options.webhookSecret !== undefined ? options.webhookSecret : process.env.STRIPE_WEBHOOK_SECRET
  const resolvedRecordTestPayment =
    options.recordTestPayment === undefined && pool
      ? (input) => recordTestPayment(pool, input, options.onWalletChange)
      : options.recordTestPayment

  let onPaymentPaidHandler =
    typeof options.onPaymentPaid === 'function' ? options.onPaymentPaid : null

  const service = createPaymentsService({
    pool,
    stripe,
    webhookSecret,
    publicUrl: options.publicUrl,
    getRecordTestPayment: () =>
      typeof resolvedRecordTestPayment === 'function' ? resolvedRecordTestPayment : null,
    getOnPaymentPaid: () => onPaymentPaidHandler,
    readOffers: options.readOffers,
    logger: app.log,
  })

  app.get('/api/payments/config', async (request, reply) => {
    guest(request, reply)
    return {
      available: Boolean(pool && stripe),
      shoppingAvailable: Boolean(pool && stripe && webhookSecret && resolvedRecordTestPayment),
      workshopAvailable: Boolean(pool && stripe && webhookSecret && resolvedRecordTestPayment),
      walletConnected: typeof resolvedRecordTestPayment === 'function',
      sampleAmountVnd: SAMPLE_CHECKOUT_CASE.amountVnd,
      source: 'sandbox',
    }
  })

  app.post('/api/payments/checkout', async (request, reply) => {
    const recipient = guest(request, reply)
    const parsed = checkoutBodySchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Yêu cầu tạo phiên thanh toán thử không hợp lệ.' })
    }
    try {
      const created =
        parsed.data.mode === 'sample'
          ? await service.createCheckout({ sessionId: recipient, ...SAMPLE_CHECKOUT_CASE })
          : parsed.data.mode === 'shopping'
            ? await service.createShoppingCheckout({
                sessionId: recipient,
                revision: parsed.data.revision,
                expectedAmountVnd: parsed.data.expectedAmountVnd,
              })
            : await service.createWorkshopCheckout({
                sessionId: recipient,
                registrationId: parsed.data.registrationId,
              })
      return reply.code(201).send(created)
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.get('/api/payments/:paymentId', async (request, reply) => {
    const recipient = guest(request, reply)
    try {
      const payment = await service.getPaymentForSession(recipient, request.params.paymentId)
      if (!payment)
        return reply.code(404).send({ error: 'Không tìm thấy hồ sơ thanh toán trong phiên này.' })
      return payment
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.post('/api/payments/:paymentId/reconcile', async (request, reply) => {
    const recipient = guest(request, reply)
    try {
      const payment = await service.reconcilePaymentForSession(recipient, request.params.paymentId)
      if (!payment)
        return reply.code(404).send({ error: 'Không tìm thấy hồ sơ thanh toán trong phiên này.' })
      return payment
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.post('/api/payments/:paymentId/cancel', async (request, reply) => {
    const recipient = guest(request, reply)
    try {
      const payment = await service.cancelPaymentForSession(recipient, request.params.paymentId)
      if (!payment)
        return reply.code(404).send({ error: 'Không tìm thấy hồ sơ thanh toán trong phiên này.' })
      return payment
    } catch (error) {
      return sendError(reply, error, app.log)
    }
  })

  app.register(async function stripeWebhookPlugin(scope) {
    scope.removeContentTypeParser('application/json')
    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (_request, body, done) => {
        done(null, body)
      },
    )

    scope.post('/api/payments/stripe/webhook', async (request, reply) => {
      const signature = request.headers['stripe-signature']
      try {
        return await service.handleStripeWebhook(
          request.body,
          Array.isArray(signature) ? signature[0] : signature,
        )
      } catch (error) {
        return sendError(reply, error, app.log)
      }
    })
  })

  return {
    createCheckout: service.createCheckout,
    createShoppingCheckout: service.createShoppingCheckout,
    createWorkshopCheckout: service.createWorkshopCheckout,
    setOnPaymentPaid(handler) {
      onPaymentPaidHandler = typeof handler === 'function' ? handler : null
    },
    service,
  }
}
