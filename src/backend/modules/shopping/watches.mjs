import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { branchStatus } from './stock.mjs'
import { getProductOffers } from './abby.mjs'
import { transaction } from '../../platform/transaction.mjs'
import {
  backgroundRunFailures,
  cancelRuns,
  recordRun,
  updateRun,
} from '../../platform/jobs/repository.ts'

export { transaction }

const watchId = z.string().uuid()

export function resumeVersion(id, source, items, branch) {
  const prices = items
    .map(({ id, sku, quantity, price }) => [id, sku, quantity, price])
    .sort((a, b) => a[0] - b[0])
  const stock = branch?.details
    .map(({ id, outcome, quantity, sourceError, label }) => [
      id,
      outcome,
      quantity,
      Boolean(sourceError),
      quantity == null && !sourceError ? label : null,
    ])
    .sort((a, b) => a[0] - b[0])
  return createHash('sha256')
    .update(JSON.stringify([id, source, prices, branch?.name, stock]))
    .digest('hex')
}

export function cartScope(view) {
  const { state, plan } = view
  if (!state?.branch || !(plan?.allSkus ?? plan?.complete) || !plan.items.length) return null
  return JSON.stringify([
    state.dish,
    state.count,
    [...state.pantry].sort(),
    state.branch,
    plan.recipeIndex,
    plan.items.map(({ id, sku, quantity }) => [id, sku, quantity]).sort((a, b) => a[0] - b[0]),
  ])
}

export const lockCart = (db, recipient) =>
  db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [recipient])

export async function invalidateRecipeWatches(client, recipient, scope) {
  const { rows } = await client.query(
    `UPDATE shopping_watches SET stopped_at = now(), stop_reason = 'cart_changed'
    WHERE recipient = $1 AND stopped_at IS NULL AND snapshot->>'catalog' IS NULL AND scope IS DISTINCT FROM $2 RETURNING id`,
    [recipient, scope],
  )
  for (const { id } of rows)
    await cancelRuns(client, recipient, 'shopping-stock', id, 'watch-changed')
}

function snapshotView(view) {
  const { state, plan } = view
  return {
    state,
    plan: { ...plan, alternatives: [] },
  }
}

const catalogScope = (snapshot) =>
  JSON.stringify([
    'catalog',
    snapshot.state.branch,
    ...snapshot.plan.items.map(({ id, sku, quantity }) => [id, sku, quantity]),
  ])

async function priceWatchedItems(items) {
  const offers = await getProductOffers(
    items.map((item) => item.id),
    { fresh: true },
  )
  return items.map((item, index) =>
    offers[index]?.sku === item.sku
      ? { ...item, ...offers[index], pack: item.pack }
      : { ...item, price: null },
  )
}

const totalFor = (items) =>
  items.every((item) => item.price !== null)
    ? items.reduce((total, item) => total + item.price * item.quantity, 0)
    : null

function confirmed(previous, details) {
  const next = { ...previous }
  for (const detail of details) {
    if (detail.outcome !== 'unknown') next[detail.id] = detail.outcome
  }
  return next
}

function messages(previous, observation) {
  const names = (rows) =>
    rows.map((item) => item.name + ' (cần ' + item.required + ' gói)').join(', ')
  const { details, name } = observation
  const missing = details.filter((item) => item.outcome === 'short')
  const short = missing.filter((item) => previous[item.id] === 'listed')
  const recovered = details.filter(
    (item) => item.outcome === 'listed' && previous[item.id] === 'short',
  )
  const unknown = details.filter((item) => item.outcome === 'unknown')
  const result = []
  if (short.length)
    result.push({
      title: 'Giỏ Abby đang thiếu hàng',
      body: 'Abby ' + name + ' vừa thiếu ' + names(short) + '. Mở giỏ để xem cách mua tiếp.',
    })
  if (recovered.length)
    result.push({
      title: 'Nguyên liệu trong giỏ đã có lại',
      recovered: true,
      body:
        'Abby ' +
        name +
        ' đã có đủ số gói cần cho ' +
        names(recovered) +
        '. ' +
        (missing.length ? 'Giỏ vẫn thiếu ' + names(missing) + '. ' : '') +
        (unknown.length ? 'Chưa xác minh ' + names(unknown) + '. ' : '') +
        'Bạn muốn quay lại mua không?',
    })
  return result
}

export function registerWatches(app, guest, services, stock) {
  const testEnabled = Boolean(services && stock.canWatchTest)
  const abbyEnabled = Boolean(services && stock.canWatchAbby)
  const enabledFor = (source) => (source === 'test' ? testEnabled : abbyEnabled)
  const watchers = { enabledFor }
  if (!services) return watchers
  const { pool, boss, publishNotice, registerCaseType } = services
  const queueFor = (source) => 'abby-cart-watch-' + source
  const intervalFor = (source) => (source === 'test' ? 2 : 1800)
  const pathFor = (id) => '/gio-theo-doi/' + id
  const runFor = (ownerId, id, step) => ({
    ownerId,
    kind: 'shopping-stock',
    key: id + ':' + step,
    resourceId: id,
  })
  registerCaseType('shopping', {
    path: pathFor,
    async owns(db, ownerId, id) {
      const result = await db.query(
        'SELECT 1 FROM shopping_watches WHERE recipient = $1 AND id = $2',
        [ownerId, id],
      )
      return Boolean(result.rowCount)
    },
  })

  async function enqueue(client, ownerId, id, step, source) {
    const scheduledAt = new Date(Date.now() + intervalFor(source) * 1000)
    const queue = queueFor(source)
    const jobId = await boss.send(
      queue,
      { id, step },
      {
        startAfter: scheduledAt,
        retryLimit: 8,
        retryDelay: 15,
        retryBackoff: true,
        deadLetter: backgroundRunFailures,
        db: { executeSql: (sql, values) => client.query(sql, values) },
      },
    )
    if (!jobId) throw new Error('Could not schedule Abby stock check')
    await recordRun(client, { ...runFor(ownerId, id, step), scheduledAt, queue, jobId })
  }

  async function observe(recipient, snapshot, fresh = false, source) {
    const { items } = snapshot.plan
    const inventory = await stock.read(recipient, items, { fresh, source, watch: true })
    return branchStatus(items, inventory, snapshot.state.branch)
  }

  app.addHook('onReady', async () => {
    await pool.query('SELECT preparation FROM shopping_watches LIMIT 0')
    if (testEnabled) {
      await pool.query('SELECT quantity FROM shopping_stock_fixtures LIMIT 0')
    }
    const sources = [...(testEnabled ? ['test'] : []), ...(abbyEnabled ? ['abby'] : [])]
    for (const source of sources) {
      const queue = queueFor(source)
      await boss.createQueue(queue)
      if (process.env.PAPA_WORKER === '0') continue
      const pollingIntervalSeconds =
        source === 'test' ? 0.5 : process.env.NODE_ENV === 'production' ? 15 : 5
      await boss.work(queue, { pollingIntervalSeconds }, async ([job]) => {
        const { id, step } = job.data
        const {
          rows: [before],
        } = await pool.query(
          `SELECT recipient, snapshot, confirmed FROM shopping_watches
          WHERE id = $1 AND step = $2 AND source = $3 AND stopped_at IS NULL`,
          [id, step, source],
        )
        if (!before) return
        const run = runFor(before.recipient, id, step)
        await recordRun(pool, { ...run, scheduledAt: new Date(), queue, jobId: job.id })
        const observed = await observe(before.recipient, before.snapshot, false, source)
        const updates = messages(before.confirmed, observed)
        let preparation = null
        if (updates.some((message) => message.recovered)) {
          const items = await priceWatchedItems(before.snapshot.plan.items).catch(() =>
            before.snapshot.plan.items.map((item) => ({ ...item, price: null })),
          )
          preparation = {
            items: items.map(({ price, quantity, ...item }, index) => ({
              ...item,
              unitPrice: price,
              required: quantity,
              available: observed.details[index].quantity,
            })),
            branch: observed.name,
            stock: observed,
            estimatedTotal: totalFor(items),
            stockSource: source,
            priceSource: 'abby',
            preparedAt: new Date().toISOString(),
          }
        }

        await transaction(pool, async (client) => {
          const {
            rows: [current],
          } = await client.query(
            `SELECT confirmed FROM shopping_watches
            WHERE id = $1 AND step = $2 AND source = $3 AND stopped_at IS NULL FOR UPDATE`,
            [id, step, source],
          )
          if (!current) {
            await updateRun(client, run, { state: 'cancelled', reason: 'watch-changed' })
            return
          }
          let firstNotice
          let recoveredNotice = false
          for (const { title, body: text, recovered } of updates) {
            const price = recovered
              ? preparation.estimatedTotal === null
                ? ' Chưa xác minh đủ giá giỏ.'
                : ' Xem giá Abby đã kiểm tra trước khi gửi tin.'
              : ''
            const body = (source === 'test' ? '[Tồn thử] ' : '') + text + price
            const { noticeId } = await publishNotice(client, {
              sessionId: before.recipient,
              caseKind: 'shopping',
              caseId: id,
              path: pathFor(id),
              title,
              body,
              dedupeKey: `shopping-watch:${id}:${step}:${recovered ? 'recovered' : 'short'}`,
            })
            firstNotice ??= noticeId
            if (recovered) recoveredNotice = true
          }
          if (recoveredNotice && typeof services?.onStockSignal === 'function') {
            await services.onStockSignal(client, {
              ownerId: before.recipient,
              watchId: id,
              step,
              branch: observed.name,
              source,
              estimatedTotal: preparation?.estimatedTotal ?? null,
            })
          }
          await client.query(
            `UPDATE shopping_watches SET confirmed = $2, observation = $3,
            preparation = CASE WHEN $4 THEN $5::jsonb ELSE preparation END,
            checked_at = now(), step = step + 1 WHERE id = $1`,
            [
              id,
              JSON.stringify(confirmed(current.confirmed, observed.details)),
              JSON.stringify(observed),
              Boolean(updates.length),
              preparation && JSON.stringify(preparation),
            ],
          )
          await updateRun(client, run, {
            state: 'completed',
            noticeId: firstNotice,
            reason: firstNotice ? undefined : 'no-stock-transition',
          })
          if (!firstNotice) {
            await client.query(
              `DELETE FROM app_background_runs
              WHERE id IN (
                SELECT id FROM app_background_runs
                WHERE owner_id = $1 AND kind = 'shopping-stock' AND resource_id = $2
                  AND state = 'completed' AND notice_id IS NULL AND reason = 'no-stock-transition'
                ORDER BY updated_at DESC, id DESC
                OFFSET 3
              )`,
              [before.recipient, id],
            )
          }
          await enqueue(client, before.recipient, id, step + 1, source)
        })
      })
    }
  })

  watchers.current = async (recipient, source) => {
    const effectiveSource = source ?? (await stock.sourceFor(recipient))
    const {
      rows: [row],
    } = await pool.query(
      `SELECT id, checked_at AS "checkedAt", snapshot
      FROM shopping_watches WHERE recipient = $1 AND source = $2 AND stopped_at IS NULL`,
      [recipient, effectiveSource],
    )
    if (!row) return null
    const { id, checkedAt, snapshot } = row
    return {
      id,
      checkedAt,
      ...(snapshot.catalog && {
        sku: snapshot.plan.items[0].sku,
        quantity: snapshot.plan.items[0].quantity,
        branch: snapshot.state.branch,
      }),
    }
  }

  watchers.loadSnapshot = async (recipient, id) => {
    const {
      rows: [row],
    } = await pool.query('SELECT snapshot FROM shopping_watches WHERE id = $1 AND recipient = $2', [
      id,
      recipient,
    ])
    return row?.snapshot
  }

  watchers.invalidate = invalidateRecipeWatches

  const readCart = async (db, recipient) => {
    const {
      rows: [row],
    } = await db.query(`SELECT conversation FROM shopping_conversations WHERE recipient = $1`, [
      recipient,
    ])
    return row?.conversation.view
  }

  watchers.start = async (recipient, { view, catalog, expectedWatchId }, reply) => {
    const source = await stock.sourceFor(recipient)
    if (!enabledFor(source))
      return reply.code(503).send({ error: 'Theo dõi tồn Abby chưa được bật.' })
    const snapshot = catalog ?? snapshotView(view)
    if (!snapshot.plan.items.some((item) => stock.canWatchProduct(item, source))) {
      return reply
        .code(409)
        .send({ error: 'Báo hàng về trong bản thử chỉ dùng sản phẩm trong kịch bản.' })
    }
    const scope = catalog ? catalogScope(snapshot) : cartScope(view)
    const observed = await observe(recipient, snapshot, true, source)
    if (catalog && observed.outcome !== 'short') {
      return reply
        .code(409)
        .send({ error: 'Tồn đã đổi hoặc chưa xác minh được. Bạn kiểm tồn lại trước khi theo dõi.' })
    }
    return transaction(pool, async (client) => {
      await lockCart(client, recipient)
      const latest = await readCart(client, recipient)
      if (latest?.revision !== view.revision || (!catalog && cartScope(latest) !== scope)) {
        return reply
          .code(409)
          .send({ error: 'Giỏ đã thay đổi. Hãy mở lại giỏ trước khi theo dõi.' })
      }
      const {
        rows: [active],
      } = await client.query(
        `SELECT id, scope, source FROM shopping_watches
        WHERE recipient = $1 AND stopped_at IS NULL FOR UPDATE`,
        [recipient],
      )
      if (active?.scope === scope && active.source === source) return { id: active.id }
      if (expectedWatchId !== undefined && expectedWatchId !== (active?.id ?? null)) {
        return reply
          .code(409)
          .send({ error: 'Lượt theo dõi đã đổi. Bạn xem lại trước khi đăng ký.' })
      }
      if (active) {
        await client.query(
          `UPDATE shopping_watches SET stopped_at = now(), stop_reason = 'cart_changed' WHERE id = $1`,
          [active.id],
        )
        await cancelRuns(client, recipient, 'shopping-stock', active.id, 'watch-changed')
      }
      const id = randomUUID()
      await client.query(
        `INSERT INTO shopping_watches (id, recipient, scope, source, snapshot, confirmed, observation)
        VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          id,
          recipient,
          scope,
          source,
          JSON.stringify(snapshot),
          JSON.stringify(confirmed({}, observed.details)),
          JSON.stringify(observed),
        ],
      )
      await enqueue(client, recipient, id, 0, source)
      return { id }
    })
  }

  app.post('/api/shopping/watch', async (request, reply) => {
    const recipient = guest(request, reply)
    const source = await stock.sourceFor(recipient)
    if (!enabledFor(source))
      return reply.code(503).send({ error: 'Theo dõi tồn Abby chưa được bật.' })
    const input = z
      .object({
        revision: z.number().int().nonnegative(),
        expectedWatchId: watchId.nullable().optional(),
      })
      .safeParse(request.body)
    if (!input.success) return reply.code(400).send()
    const view = await readCart(pool, recipient)
    if (!view || !cartScope(view) || view.revision !== input.data.revision) {
      return reply
        .code(409)
        .send({ error: 'Giỏ đã thay đổi hoặc thiếu SKU, số lượng hay chi nhánh.' })
    }
    return watchers.start(recipient, { view, expectedWatchId: input.data.expectedWatchId }, reply)
  })

  app.get('/api/shopping/watches/:id', async (request, reply) => {
    const recipient = guest(request, reply)
    const id = watchId.safeParse(request.params.id)
    if (!id.success) return reply.code(404).send()
    const {
      rows: [row],
    } = await pool.query(
      `SELECT w.id, w.snapshot, w.source, w.observation, w.preparation, w.checked_at AS "checkedAt",
      w.stopped_at AS "stoppedAt", w.stop_reason AS "stopReason",
      c.conversation->'view' AS "currentView"
      FROM shopping_watches w LEFT JOIN shopping_conversations c ON c.recipient = w.recipient
      WHERE w.id = $1 AND w.recipient = $2`,
      [id.data, recipient],
    )
    if (!row) return reply.code(404).send()
    const { currentView, ...record } = row
    const matches =
      record.snapshot.catalog ||
      (currentView && cartScope(currentView) === cartScope(record.snapshot))
    const reviewed = record.preparation
    return {
      ...record,
      current: Boolean(matches),
      revision: currentView?.revision ?? 0,
      canStop: !record.stoppedAt,
      resumeVersion: resumeVersion(
        record.id,
        record.source,
        reviewed
          ? reviewed.items.map((item) => ({
              ...item,
              price: item.unitPrice,
              quantity: item.required,
            }))
          : record.snapshot.plan.items,
        reviewed?.stock ?? record.observation,
      ),
    }
  })

  app.post('/api/shopping/watches/:id/stop', async (request, reply) => {
    const recipient = guest(request, reply)
    const id = watchId.safeParse(request.params.id)
    if (!id.success) return reply.code(404).send()
    const stopped = await transaction(pool, async (client) => {
      const result = await client.query(
        `UPDATE shopping_watches SET stopped_at = COALESCE(stopped_at, now()),
        stop_reason = COALESCE(stop_reason, 'stopped') WHERE id = $1 AND recipient = $2`,
        [id.data, recipient],
      )
      if (!result.rowCount) return false
      await cancelRuns(client, recipient, 'shopping-stock', id.data, 'watch-stopped')
      return true
    })
    if (!stopped) return reply.code(404).send()
    return reply.code(204).send()
  })

  return watchers
}
