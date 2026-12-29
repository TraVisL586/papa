import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { transaction } from '../../platform/transaction.mjs'
import { lockDemoWalletLedger } from './ledger.mjs'
import { readWallet } from './routes.mjs'
import { forecastCashflow } from './forecast.mjs'
import { cashflowMessage } from './notice.mjs'

const queue = 'finance-cashflow-reviews'
const edit = z
  .object({
    revision: z.number().int().nonnegative(),
    enabled: z.boolean(),
    days: z.number().int().min(1).max(30).default(7),
  })
  .strict()
const view = (row) => ({
  available: true,
  id: row?.id ?? null,
  enabled: row?.enabled ?? false,
  days: row?.days ?? 7,
  revision: row?.revision ?? 0,
  artifact: row?.artifact ?? null,
  checkedAt: row?.checked_at ?? null,
})
const watchResponseSchema = z.object({
  available: z.boolean(),
  id: z.string().uuid().nullable(),
  enabled: z.boolean(),
  days: z.number().int().min(1).max(30),
  revision: z.number().int().nonnegative(),
  artifact: z.unknown().nullable(),
  checkedAt: z.union([z.date(), z.string()]).nullable(),
})
const path = (id) => '/tai-chinh/dong-tien/' + id

/** Persist evidence before notice; no model call is needed to decide a cash shortfall. */
export function registerFinanceMonitoring(app, guest, services) {
  const { pool, boss, publishNotice, registerCaseType, onMonitoringChange } = services ?? {}
  const available = Boolean(pool && boss && publishNotice && registerCaseType)
  async function get(client, owner) {
    const { rows } = await client.query(
      'SELECT * FROM finance_cashflow_watches WHERE recipient = $1',
      [owner],
    )
    return rows[0]
  }
  app.get('/api/finance/watch', async (request, reply) => {
    const owner = guest(request, reply)
    const payload = available ? view(await get(pool, owner)) : { ...view(), available: false }
    return watchResponseSchema.parse(payload)
  })
  async function enqueue(client, recipient) {
    await boss.send(
      queue,
      { recipient },
      {
        retryLimit: 3,
        retryDelay: 5,
        db: { executeSql: (sql, values) => client.query(sql, values) },
      },
    )
  }
  app.post('/api/finance/watch', async (request, reply) => {
    const owner = guest(request, reply)
    if (!available) return reply.code(503).send({ error: 'Theo dõi dòng tiền chưa sẵn sàng.' })
    const parsed = edit.safeParse(request.body)
    if (!parsed.success) return reply.code(400).send({ error: 'Cấu hình theo dõi không hợp lệ.' })
    return transaction(pool, async (client) => {
      await lockDemoWalletLedger(client, owner)
      const previous = await get(client, owner)
      if ((previous?.revision ?? 0) !== parsed.data.revision)
        return reply
          .code(409)
          .send({ error: 'Cấu hình vừa thay đổi. Bạn tải lại để xem bản mới.', ...view(previous) })
      const { enabled, days } = parsed.data
      const {
        rows: [row],
      } = await client.query(
        `INSERT INTO finance_cashflow_watches (id, recipient, enabled, days)
        VALUES ($1, $2, $3, $4) ON CONFLICT (recipient) DO UPDATE SET enabled = $3, days = $4,
        revision = finance_cashflow_watches.revision + 1, updated_at = now() RETURNING *`,
        [randomUUID(), owner, enabled, days],
      )
      await client.query(
        `UPDATE wallet_demo_sessions SET finance_studio=finance_studio || $2::jsonb WHERE recipient=$1`,
        [owner, JSON.stringify({ monitoringEnabled: enabled })],
      )
      if (enabled) {
        await enqueue(client, owner)
        await onMonitoringChange?.(client, owner)
      }
      return view(row)
    })
  })
  async function configure(client, owner, enabled) {
    if (!available) {
      if (enabled)
        throw Object.assign(
          new Error('Theo dõi chưa sẵn sàng. Bạn có thể bỏ chọn theo dõi rồi kích hoạt ví.'),
          { statusCode: 503 },
        )
      return
    }
    await client.query(
      `INSERT INTO finance_cashflow_watches (id,recipient,enabled) VALUES ($1,$2,$3)
      ON CONFLICT (recipient) DO UPDATE SET enabled=$3, artifact=NULL, alert_signature=NULL,
      checked_at=NULL, revision=finance_cashflow_watches.revision+1, updated_at=now()`,
      [randomUUID(), owner, enabled],
    )
  }
  if (!available) return { onWalletChange: async () => {}, configure }
  registerCaseType('finance', {
    path,
    async present(owner, id) {
      const record = await get(pool, owner)
      if (!record || record.id !== id) return null
      return cashflowMessage(
        forecastCashflow(await readWallet(pool, owner), { days: record.days }),
        record.enabled,
      )
    },
    async owns(client, owner, id) {
      return (
        (
          await client.query(
            'SELECT 1 FROM finance_cashflow_watches WHERE id = $1 AND recipient = $2',
            [id, owner],
          )
        ).rowCount > 0
      )
    },
  })
  async function review(recipient) {
    await transaction(pool, async (client) => {
      await lockDemoWalletLedger(client, recipient)
      const row = await get(client, recipient)
      if (!row?.enabled) return
      const wallet = await readWallet(client, recipient)
      if (!wallet || wallet.financeStudio?.monitoringEnabled === false) return
      const artifact = forecastCashflow(wallet, { days: row.days })
      const inferred =
        artifact.status !== 'short' && artifact.history?.estimatedForecast?.status === 'short'
      const alert =
        artifact.status === 'short'
          ? artifact
          : inferred
            ? artifact.history.estimatedForecast
            : null
      const signature = alert
        ? createHash('sha256')
            .update(
              JSON.stringify([
                row.id,
                inferred ? 'history' : 'bills',
                alert.shortfallVnd,
                alert.timeline.map((item) => [item.id, item.amountVnd, item.dueDate ?? item.date]),
              ]),
            )
            .digest('hex')
        : null
      await client.query(
        `UPDATE finance_cashflow_watches SET artifact = $2::jsonb, checked_at = now(), alert_signature = $3
        WHERE recipient = $1`,
        [recipient, JSON.stringify(artifact), signature],
      )
      if (!signature || signature === row.alert_signature) return
      await publishNotice(client, {
        sessionId: recipient,
        caseKind: 'finance',
        caseId: row.id,
        title: inferred
          ? 'Các khoản lặp có thể làm ví thiếu tiền'
          : 'Bạn cần giữ tiền cho hóa đơn sắp tới',
        body:
          (inferred ? '[Mô phỏng · Ước tính từ lịch sử] ' : '[Mô phỏng] ') +
          cashflowMessage(artifact).message,
        path: path(row.id),
        dedupeKey: 'cashflow:' + signature + ':' + (row.checked_at?.toISOString() ?? 'initial'),
      })
    })
  }
  app.addHook('onReady', async () => {
    await boss.createQueue(queue)
    if (process.env.PAPA_WORKER === '0') return
    await boss.work(queue, { pollingIntervalSeconds: 1 }, async (jobs) => {
      for (const job of jobs) {
        if (job.data.recipient) await review(job.data.recipient)
        else {
          const { rows } =
            await pool.query(`SELECT recipient FROM finance_cashflow_watches WHERE enabled
            ORDER BY checked_at NULLS FIRST, recipient LIMIT 50`)
          for (const row of rows) await review(row.recipient)
        }
      }
    })
    await boss.schedule(queue, '*/15 * * * *', {})
  })
  return {
    configure,
    onWalletChange: async (client, owner) => {
      if ((await get(client, owner))?.enabled) await enqueue(client, owner)
    },
  }
}
