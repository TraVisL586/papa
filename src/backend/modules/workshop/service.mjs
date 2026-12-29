import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { readWallet } from '../wallet/routes.mjs'
import { transaction } from '../../platform/transaction.mjs'
import { PretixClientError } from './pretix.mjs'
import { computeAvailableWalletVnd, evaluateEventAgainstCalendarAndTravel } from './proactive.mjs'

const uuidSchema = z.string().uuid()

export class WorkshopServiceError extends Error {
  /**
   * @param {number} statusCode
   * @param {string} code
   * @param {string} message
   * @param {{ path?: string, registrationId?: string }} [meta]
   */
  constructor(statusCode, code, message, meta = {}) {
    super(message)
    this.name = 'WorkshopServiceError'
    this.statusCode = statusCode
    this.code = code
    this.path = meta.path
    this.registrationId = meta.registrationId
  }
}

function mapRegistrationStatus(pretixStatus) {
  switch (pretixStatus) {
    case 'p':
      return 'confirmed'
    case 'e':
      return 'expired'
    case 'c':
      return 'cancelled'
    default:
      return 'pending'
  }
}

function toIsoString(value) {
  if (!value) return null
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function registrationView(row) {
  return {
    id: row.id,
    path: `/workshop/${row.id}`,
    eventSlug: row.event_slug,
    eventName: row.event_name,
    eventLocation: row.event_location ?? null,
    startsAt: toIsoString(row.starts_at),
    endsAt: toIsoString(row.ends_at),
    itemId: row.item_id ?? null,
    itemName: row.item_name ?? null,
    amountVnd: Number(row.amount_vnd),
    currency: row.currency,
    pretixOrderCode: row.pretix_order_code ?? null,
    pretixStatus: row.pretix_status ?? null,
    status: row.status,
    paymentId: row.payment_id ?? null,
    paidAt: toIsoString(row.paid_at),
    cancelledAt: toIsoString(row.cancelled_at),
    calendarSyncedAt: toIsoString(row.calendar_synced_at),
    reconcileState: row.reconcile_state ?? 'synced',
    reconcileNote: row.reconcile_note ?? null,
    lastReconciledAt: toIsoString(row.last_reconciled_at),
    attendeeName: row.attendee_name ?? null,
    attendeeEmail: row.attendee_email ?? null,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
    source: 'sandbox',
  }
}

function watchView(row) {
  return {
    id: row.id,
    path: `/workshop/${row.id}`,
    eventSlug: row.event_slug,
    eventName: row.event_name,
    eventLocation: row.event_location ?? null,
    startsAt: toIsoString(row.starts_at),
    endsAt: toIsoString(row.ends_at),
    amountVnd: row.amount_vnd == null ? null : Number(row.amount_vnd),
    state: row.state,
    lastReason: row.last_reason ?? null,
    uj1NotifiedAt: toIsoString(row.uj1_notified_at),
    uj2NotifiedAt: toIsoString(row.uj2_notified_at),
    lastAvailableNumber: row.last_available_number ?? null,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
    source: 'sandbox',
  }
}

function conflictView(row) {
  return {
    id: row.id,
    registrationId: row.registration_id,
    appointmentId: row.appointment_id,
    appointmentVersion: row.appointment_version,
    appointmentTitle: row.appointment_title,
    appointmentStartAt: toIsoString(row.appointment_start_at),
    appointmentEndAt: toIsoString(row.appointment_end_at),
    conflictKind: row.conflict_kind,
    reason: row.reason,
    resolvedAt: toIsoString(row.resolved_at),
    createdAt: toIsoString(row.created_at),
  }
}

function isMissingSchemaError(error) {
  return error?.code === '42P01' || error?.code === '42703'
}

/**
 * Create the domain service managing Pretix Test Mode workshop lookups and session-scoped registrations.
 * @param {{ pool?: any, pretix: ReturnType<import('./pretix.mjs').createPretixClient>, notifications?: any, logger?: { warn?: Function } }} options
 */
export function createWorkshopService(options) {
  const { pool, pretix, notifications, logger, onSignalTx } = options
  /** @type {Map<string, Promise<unknown>>} */
  const inflightRegistrations = new Map()
  /** @type {Map<string, Promise<unknown>>} */
  const inflightReconciliations = new Map()

  async function withRegistrationLock(registrationId, action) {
    const existing = inflightReconciliations.get(registrationId)
    const run = (existing ?? Promise.resolve()).catch(() => {}).then(action)
    inflightReconciliations.set(registrationId, run)
    try {
      return await run
    } finally {
      if (inflightReconciliations.get(registrationId) === run) {
        inflightReconciliations.delete(registrationId)
      }
    }
  }

  async function readWalletSummary(sessionId) {
    if (!pool) return null
    try {
      const wallet = await readWallet(pool, sessionId)
      if (!wallet) return null
      const check = computeAvailableWalletVnd(wallet)
      return {
        balanceVnd: wallet.balanceVnd,
        balanceRecordedAt: wallet.balanceRecordedAt,
        bills7dVnd: check.bills7dVnd,
        availableVnd: check.availableVnd,
        unknownBills: check.unknownBills,
        currency: wallet.currency,
        source: wallet.source,
      }
    } catch (error) {
      logger?.warn?.({ err: error }, 'Failed to read wallet summary for workshop view')
      return null
    }
  }

  async function emitRegistrationNotice(row, { title, body, dedupeSuffix }) {
    if (!notifications?.publishNotice || !pool || !row?.pretix_order_code) return null
    try {
      return await notifications.publishNotice(pool, {
        sessionId: row.recipient,
        caseKind: 'workshop',
        caseId: row.id,
        title,
        body,
        path: `/workshop/${row.id}`,
        dedupeKey: `workshop/${row.id}/${dedupeSuffix}`,
      })
    } catch (error) {
      logger?.warn?.(
        { err: error, registrationId: row.id },
        'Failed to publish workshop registration notice',
      )
      return null
    }
  }

  function assertPool() {
    if (!pool) {
      throw new WorkshopServiceError(
        503,
        'DATABASE_NOT_AVAILABLE',
        'Cơ sở dữ liệu PostgreSQL chưa sẵn sàng cho luồng sự kiện.',
      )
    }
  }

  async function ensureRegistrationTableReady() {
    assertPool()
    try {
      const {
        rows: [check],
      } = await pool.query(
        `SELECT to_regclass('public.workshop_registrations') AS reg,
                EXISTS (
                  SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'workshop_registrations' AND column_name = 'reconcile_state'
                ) AS has_reconcile`,
      )
      if (!check?.reg || !check?.has_reconcile) {
        throw new WorkshopServiceError(
          503,
          'DATABASE_NOT_MIGRATED',
          'Bảng đăng ký sự kiện chưa được khởi tạo (cần chạy pnpm migrate).',
        )
      }
    } catch (error) {
      if (error instanceof WorkshopServiceError) throw error
      if (isMissingSchemaError(error)) {
        throw new WorkshopServiceError(
          503,
          'DATABASE_NOT_MIGRATED',
          'Bảng đăng ký sự kiện chưa được khởi tạo (cần chạy pnpm migrate).',
        )
      }
      throw error
    }
  }

  async function listEvents({ sessionId, forceRefresh = false }) {
    const [eventsResult, wallet] = await Promise.all([
      pretix.listEvents({ forceRefresh }),
      readWalletSummary(sessionId),
    ])
    return {
      available: true,
      source: 'sandbox',
      cachedAt: eventsResult.cachedAt,
      fromCache: eventsResult.fromCache,
      events: eventsResult.events,
      wallet,
    }
  }

  async function readRegistrationById(sessionId, registrationId) {
    const {
      rows: [row],
    } = await pool.query(`SELECT * FROM workshop_registrations WHERE id = $1 AND recipient = $2`, [
      registrationId,
      sessionId,
    ])
    return row ?? null
  }

  async function persistSyncedOrder(registrationId, order) {
    const status = mapRegistrationStatus(order.pretixStatus)
    const {
      rows: [updated],
    } = await pool.query(
      `UPDATE workshop_registrations
       SET pretix_order_code = $2,
           pretix_order_secret = COALESCE($3, pretix_order_secret),
           pretix_status = $4,
           status = CASE WHEN workshop_registrations.status = 'confirmed' AND $5 = 'pending' THEN 'confirmed' ELSE $5 END,
           reconcile_state = 'synced',
           reconcile_note = NULL,
           last_reconciled_at = now(),
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [
        registrationId,
        order.pretixOrderCode,
        order.pretixOrderSecret ?? null,
        order.pretixStatus,
        status,
      ],
    )
    if (updated) {
      await pool
        .query(
          `UPDATE workshop_watches SET state = 'registered', updated_at = now()
         WHERE recipient = $1 AND event_slug = $2`,
          [updated.recipient, updated.event_slug],
        )
        .catch(() => {})

      if (updated.status === 'confirmed') {
        await emitRegistrationNotice(updated, {
          title: `Đã xác nhận sự kiện · ${updated.event_name}`,
          body: `Mã đơn Pretix ${updated.pretix_order_code}. Bạn có thể mở hồ sơ để ghi vào Google Calendar.`,
          dedupeSuffix: 'confirmed',
        })
      } else if (updated.status === 'pending') {
        await emitRegistrationNotice(updated, {
          title: `Đã giữ chỗ sự kiện · ${updated.event_name}`,
          body: `Mã đơn Pretix ${updated.pretix_order_code}. Mở hồ sơ để thanh toán thử Stripe và ghi Google Calendar.`,
          dedupeSuffix: 'order-created',
        })
      } else if (updated.status === 'cancelled' || updated.status === 'expired') {
        await emitRegistrationNotice(updated, {
          title: `${updated.status === 'expired' ? 'Hết hạn giữ chỗ' : 'Đã hủy đơn'} sự kiện · ${updated.event_name}`,
          body: `Mã đơn Pretix ${updated.pretix_order_code} đã chuyển sang ${updated.status === 'expired' ? 'hết hạn' : 'đã hủy'}. Mở hồ sơ để xem chi tiết.`,
          dedupeSuffix: updated.status,
        })
      }
    }
    return updated
  }

  async function reconcileRegistrationRow(initialRow, { strict = false } = {}) {
    if (!initialRow) return { row: null, foundOnPretix: false }
    if (!pretix.configured) {
      if (strict) {
        throw new PretixClientError(
          503,
          'PRETIX_NOT_CONFIGURED',
          'Sự kiện thử chưa được cấu hình Pretix Test Mode trên máy chủ.',
        )
      }
      return { row: initialRow, foundOnPretix: null }
    }

    const needsLookup =
      !initialRow.pretix_order_code && initialRow.reconcile_state === 'needs_reconcile'
    const needsStatusSync =
      Boolean(initialRow.pretix_order_code) &&
      (initialRow.status === 'pending' ||
        initialRow.reconcile_state === 'needs_reconcile' ||
        strict)
    if (!needsLookup && !needsStatusSync) {
      return { row: initialRow, foundOnPretix: Boolean(initialRow.pretix_order_code) }
    }

    return withRegistrationLock(initialRow.id, async () => {
      const current = await readRegistrationById(initialRow.recipient, initialRow.id)
      if (!current) return { row: null, foundOnPretix: false }

      try {
        if (!current.pretix_order_code && current.reconcile_state === 'needs_reconcile') {
          const found = await pretix.findOrderByReference({
            eventSlug: current.event_slug,
            referenceId: current.id,
            attendeeEmail: current.attendee_email,
            itemId: current.item_id,
          })
          if (found) {
            const updated = await persistSyncedOrder(current.id, found)
            return { row: updated ?? current, foundOnPretix: true }
          }
          const {
            rows: [touched],
          } = await pool.query(
            `UPDATE workshop_registrations
             SET reconcile_note = $2,
                 last_reconciled_at = now(),
                 updated_at = now()
             WHERE id = $1
             RETURNING *`,
            [
              current.id,
              'Chưa thấy đơn trên Pretix cho lần gửi này. Bạn có thể đối chiếu lại hoặc gửi đăng ký lại.',
            ],
          )
          return { row: touched ?? current, foundOnPretix: false }
        }

        if (current.pretix_order_code) {
          const remote = await pretix.getOrder({
            eventSlug: current.event_slug,
            orderCode: current.pretix_order_code,
          })
          if (remote) {
            const updated = await persistSyncedOrder(current.id, remote)
            return { row: updated ?? current, foundOnPretix: true }
          }
          const {
            rows: [touched],
          } = await pool.query(
            `UPDATE workshop_registrations
             SET reconcile_state = 'needs_reconcile',
                 reconcile_note = $2,
                 last_reconciled_at = now(),
                 updated_at = now()
             WHERE id = $1
             RETURNING *`,
            [
              current.id,
              'Không tìm thấy mã đơn này trên Pretix khi đối chiếu. Hãy kiểm tra lại trên Pretix Test Mode.',
            ],
          )
          return { row: touched ?? current, foundOnPretix: false }
        }

        return { row: current, foundOnPretix: false }
      } catch (error) {
        if (strict) throw error
        logger?.warn?.(
          { err: error, registrationId: current.id },
          'Deferred Pretix reconciliation failure during passive read',
        )
        return { row: current, foundOnPretix: null }
      }
    })
  }

  async function submitOrderForIntent(row, prepared, { attendeeName, attendeeEmail }) {
    try {
      const order = await pretix.submitTestOrder({
        prepared,
        attendeeName,
        attendeeEmail,
        referenceId: row.id,
      })
      const synced = await persistSyncedOrder(row.id, order)
      return synced
    } catch (error) {
      if (error instanceof PretixClientError && error.code === 'PRETIX_ORDER_REJECTED') {
        await pool
          .query(`DELETE FROM workshop_registrations WHERE id = $1 AND pretix_order_code IS NULL`, [
            row.id,
          ])
          .catch(() => {})
        throw error
      }

      // Pretix may have already created the order before the upstream error/timeout reached us.
      if (error instanceof PretixClientError && error.code === 'PRETIX_UPSTREAM_ERROR') {
        try {
          const recovered = await pretix.findOrderByReference({
            eventSlug: row.event_slug,
            referenceId: row.id,
            attendeeEmail,
            itemId: row.item_id,
          })
          if (recovered) {
            return await persistSyncedOrder(row.id, recovered)
          }
        } catch (lookupError) {
          logger?.warn?.(
            { err: lookupError, registrationId: row.id },
            'Immediate Pretix order recovery failed after upstream error',
          )
        }

        await pool
          .query(
            `UPDATE workshop_registrations
           SET reconcile_state = 'needs_reconcile',
               reconcile_note = $2,
               updated_at = now()
           WHERE id = $1 AND pretix_order_code IS NULL`,
            [row.id, 'Chưa nhận được phản hồi từ Pretix. Hãy đối chiếu đơn trước khi tạo đơn mới.'],
          )
          .catch(() => {})

        throw new WorkshopServiceError(
          502,
          'PRETIX_UPSTREAM_ERROR',
          'Chưa nhận được xác nhận từ Pretix Test Mode. Bạn mở hồ sơ vừa tạo để đối chiếu trước khi thử lại nhé.',
          { path: `/workshop/${row.id}`, registrationId: row.id },
        )
      }

      throw error
    }
  }

  async function createRegistration({
    sessionId,
    eventSlug,
    itemId,
    attendeeName,
    attendeeEmail,
    idempotencyKey,
  }) {
    await ensureRegistrationTableReady()
    if (!pretix.configured) {
      throw new PretixClientError(
        503,
        'PRETIX_NOT_CONFIGURED',
        'Sự kiện thử chưa được cấu hình Pretix Test Mode trên máy chủ.',
      )
    }

    const recoverExisting = async (existing) => {
      if (
        existing.event_slug !== eventSlug ||
        (itemId !== undefined && existing.item_id !== itemId)
      ) {
        throw new WorkshopServiceError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Mã chống bấm lặp này đã được dùng cho một sự kiện hoặc hạng vé khác.',
        )
      }

      if (existing.pretix_order_code && existing.reconcile_state === 'synced') {
        const wallet = await readWalletSummary(sessionId)
        return {
          registration: registrationView(existing),
          path: `/workshop/${existing.id}`,
          reused: true,
          wallet,
          source: 'sandbox',
        }
      }

      const reconciled = await reconcileRegistrationRow(existing, { strict: true })
      if (reconciled.foundOnPretix && reconciled.row) {
        const wallet = await readWalletSummary(sessionId)
        return {
          registration: registrationView(reconciled.row),
          path: `/workshop/${reconciled.row.id}`,
          reused: true,
          reconciled: true,
          wallet,
          source: 'sandbox',
        }
      }

      // Pretix confirmed no order exists for this intent yet, so submitting now cannot duplicate.
      const prepared = await pretix.prepareTestOrder({ eventSlug, itemId })
      const updated = await submitOrderForIntent(reconciled.row ?? existing, prepared, {
        attendeeName: existing.attendee_name ?? attendeeName,
        attendeeEmail: existing.attendee_email ?? attendeeEmail,
      })
      const wallet = await readWalletSummary(sessionId)
      return {
        registration: registrationView(updated),
        path: `/workshop/${updated.id}`,
        reused: false,
        wallet,
        source: 'sandbox',
      }
    }

    const execute = async () => {
      if (idempotencyKey) {
        try {
          const {
            rows: [existing],
          } = await pool.query(
            `SELECT * FROM workshop_registrations WHERE recipient = $1 AND idempotency_key = $2`,
            [sessionId, idempotencyKey],
          )
          if (existing) {
            return await recoverExisting(existing)
          }
        } catch (error) {
          if (error instanceof WorkshopServiceError || error instanceof PretixClientError)
            throw error
          if (isMissingSchemaError(error)) {
            throw new WorkshopServiceError(
              503,
              'DATABASE_NOT_MIGRATED',
              'Bảng đăng ký sự kiện chưa được khởi tạo (cần chạy pnpm migrate).',
            )
          }
          throw error
        }
      }

      const prepared = await pretix.prepareTestOrder({ eventSlug, itemId })
      const id = randomUUID()
      let intentRow = null

      try {
        const {
          rows: [inserted],
        } = await pool.query(
          `INSERT INTO workshop_registrations (
            id, recipient, idempotency_key, event_slug, event_name, event_location,
            starts_at, ends_at, item_id, item_name, amount_vnd, currency,
            pretix_order_code, pretix_order_secret, pretix_status, status,
            reconcile_state, reconcile_note, attendee_name, attendee_email
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8, $9, $10, $11, $12,
            NULL, NULL, NULL, 'pending',
            'needs_reconcile', $13, $14, $15
          )
          ON CONFLICT (recipient, idempotency_key) WHERE idempotency_key IS NOT NULL
          DO NOTHING
          RETURNING *`,
          [
            id,
            sessionId,
            idempotencyKey ?? null,
            prepared.eventSlug,
            prepared.eventName,
            prepared.eventLocation,
            prepared.startsAt,
            prepared.endsAt,
            prepared.itemId,
            prepared.itemName,
            prepared.amountVnd,
            prepared.currency,
            'Đang gửi đơn thử tới Pretix Test Mode.',
            attendeeName,
            attendeeEmail,
          ],
        )

        if (!inserted) {
          if (idempotencyKey) {
            const {
              rows: [existing],
            } = await pool.query(
              `SELECT * FROM workshop_registrations WHERE recipient = $1 AND idempotency_key = $2`,
              [sessionId, idempotencyKey],
            )
            if (existing) {
              return await recoverExisting(existing)
            }
          }
          throw new WorkshopServiceError(
            500,
            'REGISTRATION_PERSIST_FAILED',
            'Không lưu được hồ sơ đăng ký sự kiện.',
          )
        }
        intentRow = inserted
      } catch (error) {
        if (error instanceof WorkshopServiceError || error instanceof PretixClientError) throw error
        if (isMissingSchemaError(error)) {
          throw new WorkshopServiceError(
            503,
            'DATABASE_NOT_MIGRATED',
            'Bảng đăng ký sự kiện chưa được khởi tạo (cần chạy pnpm migrate).',
          )
        }
        throw error
      }

      const synced = await submitOrderForIntent(intentRow, prepared, {
        attendeeName,
        attendeeEmail,
      })
      const wallet = await readWalletSummary(sessionId)
      return {
        registration: registrationView(synced),
        path: `/workshop/${synced.id}`,
        reused: false,
        wallet,
        source: 'sandbox',
      }
    }

    if (!idempotencyKey) {
      return execute()
    }

    const dedupeMapKey = `${sessionId}:${idempotencyKey}`
    const pending = inflightRegistrations.get(dedupeMapKey)
    if (pending) {
      return pending
    }

    const promise = execute()
    inflightRegistrations.set(dedupeMapKey, promise)
    try {
      return await promise
    } finally {
      if (inflightRegistrations.get(dedupeMapKey) === promise) {
        inflightRegistrations.delete(dedupeMapKey)
      }
    }
  }

  async function listRegistrationsForSession(sessionId) {
    assertPool()
    try {
      const { rows } = await pool.query(
        `SELECT * FROM workshop_registrations WHERE recipient = $1 ORDER BY created_at DESC, id DESC LIMIT 50`,
        [sessionId],
      )
      return {
        items: rows.map(registrationView),
        available: true,
        source: 'sandbox',
      }
    } catch (error) {
      if (isMissingSchemaError(error)) {
        throw new WorkshopServiceError(
          503,
          'DATABASE_NOT_MIGRATED',
          'Bảng đăng ký sự kiện chưa được khởi tạo (cần chạy pnpm migrate).',
        )
      }
      throw error
    }
  }

  async function enrichRegistrationDetail(sessionId, target) {
    const wallet = await readWalletSummary(sessionId)
    let conflicts = []
    try {
      const { rows } = await pool.query(
        `SELECT * FROM workshop_conflict_alerts
         WHERE registration_id = $1 AND resolved_at IS NULL
         ORDER BY created_at DESC`,
        [target.id],
      )
      conflicts = rows.map(conflictView)
    } catch (error) {
      if (!isMissingSchemaError(error)) throw error
    }

    let eventAnnouncement = null
    let alternativeEvents = []
    if (pretix.configured) {
      try {
        const listed = await pretix.listEvents()
        const matchingEvent = (listed.events ?? []).find((item) => item.slug === target.event_slug)
        eventAnnouncement = matchingEvent?.announcement ?? null
        if (conflicts.length > 0 && target.status !== 'cancelled') {
          for (const candidate of listed.events ?? []) {
            if (candidate.slug === target.event_slug || !candidate.available) continue
            const check = await evaluateEventAgainstCalendarAndTravel(pool, sessionId, candidate)
            if (check.status !== 'overlap') {
              alternativeEvents.push(candidate)
              if (alternativeEvents.length >= 3) break
            }
          }
        }
      } catch {
        alternativeEvents = []
      }
    }

    const lateMessageDraft =
      conflicts.length > 0
        ? `Chào mọi người, hiện lịch "${conflicts[0].appointmentTitle}" và sự kiện "${target.event_name}" đang sát hoặc trùng giờ nhau. Mình xin phép báo trước để điều chỉnh giờ tham dự cho phù hợp nhé.`
        : null

    return {
      ...registrationView(target),
      wallet,
      eventAnnouncement,
      conflicts,
      alternativeEvents,
      lateMessageDraft,
    }
  }

  async function getRegistrationForSession(sessionId, rawId) {
    assertPool()
    const parsedId = uuidSchema.safeParse(rawId)
    if (!parsedId.success) return null

    try {
      const row = await readRegistrationById(sessionId, parsedId.data)
      if (!row) return null
      const { row: synced } = await reconcileRegistrationRow(row, { strict: false })
      const target = synced ?? row
      return enrichRegistrationDetail(sessionId, target)
    } catch (error) {
      if (isMissingSchemaError(error)) {
        throw new WorkshopServiceError(
          503,
          'DATABASE_NOT_MIGRATED',
          'Bảng đăng ký sự kiện chưa được khởi tạo (cần chạy pnpm migrate).',
        )
      }
      throw error
    }
  }

  async function reconcileRegistrationForSession(sessionId, rawId) {
    await ensureRegistrationTableReady()
    const parsedId = uuidSchema.safeParse(rawId)
    if (!parsedId.success) return null

    const row = await readRegistrationById(sessionId, parsedId.data)
    if (!row) return null
    const { row: synced, foundOnPretix } = await reconcileRegistrationRow(row, { strict: true })
    const target = synced ?? row
    const detail = await enrichRegistrationDetail(sessionId, target)
    return {
      ...detail,
      foundOnPretix: Boolean(foundOnPretix),
    }
  }

  async function confirmPaymentForRegistration({ sessionId, registrationId, paymentId, paidAt }) {
    if (
      !pool ||
      !uuidSchema.safeParse(sessionId).success ||
      !uuidSchema.safeParse(registrationId).success
    ) {
      return null
    }
    const {
      rows: [updated],
    } = await pool.query(
      `UPDATE workshop_registrations
       SET status = 'confirmed',
           payment_id = $3,
           paid_at = COALESCE(paid_at, $4::timestamptz),
           pretix_status = CASE WHEN pretix_status = 'n' THEN 'p' ELSE pretix_status END,
           updated_at = now()
       WHERE id = $1 AND recipient = $2 AND status <> 'cancelled'
       RETURNING *`,
      [registrationId, sessionId, paymentId, paidAt],
    )
    if (!updated) return null
    await emitRegistrationNotice(updated, {
      title: `Đã thanh toán thử & xác nhận · ${updated.event_name}`,
      body: `Thanh toán thử hoàn tất cho mã đơn ${updated.pretix_order_code ?? ''}. Bạn có thể ghi lịch sự kiện lên Google Calendar.`,
      dedupeSuffix: 'confirmed',
    })
    return registrationView(updated)
  }

  async function cancelRegistrationForSession(sessionId, rawId) {
    assertPool()
    const parsedId = uuidSchema.safeParse(rawId)
    if (!parsedId.success) return null
    const {
      rows: [updated],
    } = await pool.query(
      `UPDATE workshop_registrations
       SET status = 'cancelled',
           pretix_status = 'c',
           cancelled_at = COALESCE(cancelled_at, now()),
           updated_at = now()
       WHERE id = $1 AND recipient = $2
       RETURNING *`,
      [parsedId.data, sessionId],
    )
    if (!updated) return null
    await pool
      .query(
        `UPDATE workshop_conflict_alerts SET resolved_at = now() WHERE registration_id = $1 AND resolved_at IS NULL`,
        [updated.id],
      )
      .catch(() => {})
    await emitRegistrationNotice(updated, {
      title: `Đã hủy giữ chỗ sự kiện · ${updated.event_name}`,
      body: 'PAPA đã đánh dấu hồ sơ đăng ký này là đã hủy.',
      dedupeSuffix: 'cancelled',
    })
    return enrichRegistrationDetail(sessionId, updated)
  }

  async function markCalendarSyncedForSession(sessionId, rawId) {
    assertPool()
    const parsedId = uuidSchema.safeParse(rawId)
    if (!parsedId.success) return null
    const {
      rows: [updated],
    } = await pool.query(
      `UPDATE workshop_registrations
       SET calendar_synced_at = COALESCE(calendar_synced_at, now()),
           updated_at = now()
       WHERE id = $1 AND recipient = $2
       RETURNING *`,
      [parsedId.data, sessionId],
    )
    if (!updated) return null
    return enrichRegistrationDetail(sessionId, updated)
  }

  async function getProfileForSession(sessionId) {
    assertPool()
    try {
      const {
        rows: [row],
      } = await pool.query(`SELECT * FROM workshop_profiles WHERE recipient = $1`, [sessionId])
      return {
        preferredKeywords: Array.isArray(row?.preferred_keywords) ? row.preferred_keywords : [],
        maxBudgetVnd: row?.max_budget_vnd == null ? null : Number(row.max_budget_vnd),
        updatedAt: toIsoString(row?.updated_at),
      }
    } catch (error) {
      if (isMissingSchemaError(error)) {
        return { preferredKeywords: [], maxBudgetVnd: null, updatedAt: null }
      }
      throw error
    }
  }

  async function updateProfileForSession(sessionId, { preferredKeywords, maxBudgetVnd }) {
    assertPool()
    const cleaned = [
      ...new Set(preferredKeywords.map((item) => String(item).trim()).filter(Boolean)),
    ].slice(0, 12)
    const saved = await transaction(pool, async (client) => {
      const {
        rows: [row],
      } = await client.query(
        `INSERT INTO workshop_profiles (recipient, preferred_keywords, max_budget_vnd)
         VALUES ($1, $2::jsonb, $3)
         ON CONFLICT (recipient) DO UPDATE SET
           preferred_keywords = EXCLUDED.preferred_keywords,
           max_budget_vnd = EXCLUDED.max_budget_vnd,
           updated_at = now()
         RETURNING *`,
        [sessionId, JSON.stringify(cleaned), maxBudgetVnd ?? null],
      )
      await onSignalTx?.(client, {
        ownerId: sessionId,
        signalType: 'workshop.profile_updated',
        entityId: sessionId,
        payload: { maxBudgetVnd: maxBudgetVnd ?? null },
        dedupeKey: `workshop.profile_updated:${sessionId}:${Date.now()}`,
      })
      return row
    })
    return {
      preferredKeywords: Array.isArray(saved.preferred_keywords) ? saved.preferred_keywords : [],
      maxBudgetVnd: saved.max_budget_vnd == null ? null : Number(saved.max_budget_vnd),
      updatedAt: toIsoString(saved.updated_at),
    }
  }

  async function listWatchesForSession(sessionId) {
    assertPool()
    try {
      const { rows } = await pool.query(
        `SELECT * FROM workshop_watches WHERE recipient = $1 ORDER BY updated_at DESC LIMIT 50`,
        [sessionId],
      )
      return { items: rows.map(watchView), available: true }
    } catch (error) {
      if (isMissingSchemaError(error)) return { items: [], available: false }
      throw error
    }
  }

  async function setWatchStateForSession(sessionId, { eventSlug, state }) {
    assertPool()
    let event = null
    if (pretix.configured) {
      try {
        const listed = await pretix.listEvents()
        event = (listed.events ?? []).find((item) => item.slug === eventSlug) ?? null
      } catch {
        event = null
      }
    }
    const {
      rows: [existing],
    } = await pool.query(
      `SELECT * FROM workshop_watches WHERE recipient = $1 AND event_slug = $2`,
      [sessionId, eventSlug],
    )
    if (!existing && !event) {
      throw new WorkshopServiceError(
        404,
        'PRETIX_EVENT_NOT_FOUND',
        'Không tìm thấy sự kiện này trên Pretix.',
      )
    }
    const id = existing?.id ?? randomUUID()
    const saved = await transaction(pool, async (client) => {
      const {
        rows: [row],
      } = await client.query(
        `INSERT INTO workshop_watches (
          id, recipient, event_slug, event_name, event_location, starts_at, ends_at,
          amount_vnd, state, last_available_number
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (recipient, event_slug) DO UPDATE SET
          state = EXCLUDED.state,
          event_name = COALESCE(EXCLUDED.event_name, workshop_watches.event_name),
          event_location = COALESCE(EXCLUDED.event_location, workshop_watches.event_location),
          starts_at = COALESCE(EXCLUDED.starts_at, workshop_watches.starts_at),
          ends_at = COALESCE(EXCLUDED.ends_at, workshop_watches.ends_at),
          amount_vnd = COALESCE(EXCLUDED.amount_vnd, workshop_watches.amount_vnd),
          last_available_number = COALESCE(EXCLUDED.last_available_number, workshop_watches.last_available_number),
          updated_at = now()
        RETURNING *`,
        [
          id,
          sessionId,
          eventSlug,
          event?.name ?? existing.event_name,
          event?.location ?? existing?.event_location ?? null,
          event?.startsAt ?? existing?.starts_at ?? null,
          event?.endsAt ?? existing?.ends_at ?? null,
          event?.defaultPriceVnd ?? existing?.amount_vnd ?? null,
          state,
          event?.availableNumber ?? existing?.last_available_number ?? null,
        ],
      )
      await onSignalTx?.(client, {
        ownerId: sessionId,
        signalType: 'workshop.watch_updated',
        entityId: eventSlug,
        payload: { eventSlug, state },
        dedupeKey: `workshop.watch_updated:${eventSlug}:${state}:${Date.now()}`,
      })
      return row
    })
    return watchView(saved)
  }

  async function getWatchForSession(sessionId, rawId) {
    assertPool()
    const parsedId = uuidSchema.safeParse(rawId)
    if (!parsedId.success) return null
    const {
      rows: [watch],
    } = await pool.query(`SELECT * FROM workshop_watches WHERE id = $1 AND recipient = $2`, [
      parsedId.data,
      sessionId,
    ])
    if (!watch) return null

    let liveEvent = null
    if (pretix.configured) {
      try {
        const listed = await pretix.listEvents()
        liveEvent = (listed.events ?? []).find((item) => item.slug === watch.event_slug) ?? null
      } catch {
        liveEvent = null
      }
    }
    const calendarCheck = await evaluateEventAgainstCalendarAndTravel(
      pool,
      sessionId,
      liveEvent ?? {
        slug: watch.event_slug,
        name: watch.event_name,
        location: watch.event_location,
        startsAt: toIsoString(watch.starts_at),
        endsAt: toIsoString(watch.ends_at),
      },
    )
    const wallet = await readWalletSummary(sessionId)

    return {
      ...watchView(watch),
      event: liveEvent,
      calendarCheck,
      wallet,
    }
  }

  async function ownsRegistration(client, sessionId, caseId) {
    if (!uuidSchema.safeParse(sessionId).success || !uuidSchema.safeParse(caseId).success) {
      return false
    }
    const { rowCount } = await client.query(
      `SELECT 1 FROM (
         SELECT 1 FROM workshop_registrations WHERE id = $1 AND recipient = $2
         UNION ALL
         SELECT 1 FROM workshop_watches WHERE id = $1 AND recipient = $2
       ) owned LIMIT 1`,
      [caseId, sessionId],
    )
    return Boolean(rowCount)
  }

  return {
    listEvents,
    createRegistration,
    listRegistrationsForSession,
    getRegistrationForSession,
    reconcileRegistrationForSession,
    confirmPaymentForRegistration,
    cancelRegistrationForSession,
    markCalendarSyncedForSession,
    getProfileForSession,
    updateProfileForSession,
    listWatchesForSession,
    setWatchStateForSession,
    getWatchForSession,
    ownsRegistration,
  }
}
