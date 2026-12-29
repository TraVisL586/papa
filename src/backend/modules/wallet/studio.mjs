import { createHash } from 'node:crypto'
import { z } from 'zod'
import { transaction } from '../../platform/transaction.mjs'
import { financeLocalDemoEnabled, financeSandboxEnabled } from '../../platform/demo-mode.ts'
import { lockDemoWalletLedger, seedDemoWallet } from './ledger.mjs'
import { readWallet } from './routes.mjs'
import { repaymentEvidenceIds, archiveStudioRepayments } from '../repayments/routes.mjs'
import { forecastCashflow } from './forecast.mjs'
import { studioScenarios, studioScenario, vietnamDay } from './studio-scenarios.mjs'
import { studioDocument } from './studio-documents.mjs'

const text = z.string().trim().max(160).nullable().optional()
const bill = z
  .object({
    amountVnd: z.number().int().safe().nonnegative().nullable(),
    dueDate: z.string().date().nullable(),
    paid: z.boolean(),
  })
  .strict()
const edit = z
  .object({
    replace: z.boolean().optional(),
    monitoringEnabled: z.boolean().optional(),
    requestId: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    anchorDate: z.string().date().nullable(),
    scenarioId: z.string().max(80).nullable(),
    openingBalanceVnd: z.number().int().safe().nullable(),
    entries: z
      .array(
        z
          .object({
            id: z.string().regex(/^studio:[\w.:-]{1,110}$/),
            label: z.string().trim().min(1).max(160),
            amountVnd: z
              .number()
              .int()
              .safe()
              .refine((n) => n !== 0),
            occurredAt: z.string().datetime({ offset: true }),
            status: z.enum(['posted', 'pending']),
            memo: text,
            senderId: text,
            reference: text,
          })
          .strict(),
      )
      .max(1000),
    bills: z.object({ electricity: bill, water: bill }).strict(),
    decisions: z
      .record(z.enum(['confirmed', 'dismissed']))
      .refine((value) => Object.keys(value).length <= 100),
    documents: z.array(studioDocument).max(30).default([]),
  })
  .strict()
const enabled = () => financeLocalDemoEnabled() || financeSandboxEnabled()
const sum = (rows) =>
  rows
    .filter((row) => row.status === 'posted')
    .reduce((total, row) => total + BigInt(row.amountVnd), 0n)
function safe(value) {
  const n = Number(value)
  if (!Number.isSafeInteger(n)) throw new RangeError('Số tiền vượt giới hạn.')
  return n
}
async function studioView(pool, owner) {
  const wallet = await readWallet(pool, owner)
  const entries = (wallet.transactions ?? []).filter((row) => row.id.startsWith('studio:'))
  const external = (wallet.transactions ?? []).filter((row) => !row.id.startsWith('studio:'))
  const meta = wallet.financeStudio ?? {}
  return {
    available: enabled(),
    revision: wallet.revision,
    balanceVnd: wallet.balanceVnd,
    setupRequired: meta.setupRequired ?? false,
    monitoringEnabled: meta.monitoringEnabled ?? null,
    anchorDate: meta.anchorDate ?? null,
    scenarioId: meta.scenarioId ?? null,
    decisions: meta.decisions ?? {},
    openingBalanceVnd:
      wallet.balanceVnd === null ? null : safe(BigInt(wallet.balanceVnd) - sum(entries)),
    entries,
    external,
    bills: Object.fromEntries(
      wallet.bills.map(({ id, amountVnd, dueDate, paid }) => [id, { amountVnd, dueDate, paid }]),
    ),
    scenarios: studioScenarios,
    documents: meta.documents ?? [],
    protectedIds: [...(await repaymentEvidenceIds(pool, owner))],
    historyReview: meta.historyReview ?? null,
    analysis: forecastCashflow(wallet).history ?? { candidates: [], estimatedForecast: null },
  }
}
export function registerFinanceStudio(app, guest, pool, onWalletChange, configureMonitoring) {
  app.get('/api/finance/studio', async (request, reply) => {
    const owner = guest(request, reply)
    if (!pool) return reply.code(503).send({ error: 'Bàn thử cần PostgreSQL.' })
    return studioView(pool, owner)
  })
  app.post('/api/finance/studio/reset', async (request, reply) => {
    const owner = guest(request, reply)
    if (!enabled()) return reply.code(404).send()
    if (!pool) return reply.code(503).send({ error: 'Ví thử cần PostgreSQL.' })
    const input = z
      .object({ revision: z.number().int().nonnegative(), requestId: z.string().uuid() })
      .strict()
      .safeParse(request.body)
    if (!input.success) return reply.code(400).send({ error: 'Yêu cầu reset không hợp lệ.' })
    return transaction(pool, async (client) => {
      await lockDemoWalletLedger(client, owner)
      const wallet = await readWallet(client, owner)
      if (wallet.financeStudio?.lastReset === input.data.requestId) return studioView(client, owner)
      if (wallet.revision !== input.data.revision)
        return reply.code(409).send({
          error: 'Ví vừa thay đổi. Tải lại trước khi reset.',
          latest: await studioView(client, owner),
        })
      await archiveStudioRepayments(client, owner)
      await seedDemoWallet(client, owner, { electricityVnd: null, electricityDueDate: null })
      // Keep a recoverable snapshot and external payment ledger; reset is scoped to the trial setup.
      const snapshot = {
        balanceVnd: wallet.balanceVnd,
        financeStudio: wallet.financeStudio,
        entries: wallet.transactions.filter((row) => row.id.startsWith('studio:')),
      }
      // Avoid recursively nesting older snapshots on repeated reset.
      delete snapshot.financeStudio?.resetSnapshot
      await client.query(
        "DELETE FROM wallet_demo_transactions WHERE recipient=$1 AND id LIKE 'studio:%'",
        [owner],
      )
      await client.query(
        `UPDATE wallet_demo_sessions SET revision=revision+1, balance_revision=revision+1,
        balance_vnd=NULL, balance_recorded_at=NULL, bill=$2::jsonb, finance_studio=$3::jsonb WHERE recipient=$1`,
        [
          owner,
          JSON.stringify({
            electricity: { amountVnd: null, dueDate: null, paid: false },
            water: { amountVnd: null, dueDate: null, paid: false },
          }),
          JSON.stringify({
            setupRequired: true,
            monitoringEnabled: false,
            lastReset: input.data.requestId,
            resetSnapshot: snapshot,
          }),
        ],
      )
      await configureMonitoring?.(client, owner, false)
      return studioView(client, owner)
    })
  })
  app.get('/api/finance/studio/scenarios/:id', async (request, reply) => {
    guest(request, reply)
    if (!enabled()) return reply.code(404).send()
    const date = z
      .string()
      .date()
      .safeParse(request.query.anchorDate ?? vietnamDay(new Date()))
    if (!date.success) return reply.code(400).send({ error: 'Ngày mô phỏng không hợp lệ.' })
    return (
      studioScenario(request.params.id, date.data) ??
      reply.code(404).send({ error: 'Không có kịch bản này.' })
    )
  })
  app.post('/api/finance/studio', async (request, reply) => {
    const owner = guest(request, reply)
    if (!enabled()) return reply.code(404).send()
    if (!pool) return reply.code(503).send({ error: 'Bàn thử cần PostgreSQL.' })
    const parsed = edit.safeParse(request.body)
    if (!parsed.success)
      return reply.code(400).send({
        error: 'Có ô chưa hợp lệ. Kiểm tra ngày, số tiền và ID.',
        issues: parsed.error.issues.map(({ path, message }) => ({ path, message })),
      })
    const data = parsed.data
    const day = data.anchorDate ?? vietnamDay(new Date())
    if (
      new Set(data.entries.map((row) => row.id)).size !== data.entries.length ||
      data.entries.some((row) => vietnamDay(new Date(row.occurredAt)) > day)
    ) {
      return reply
        .code(400)
        .send({ error: 'ID phải duy nhất và lịch sử không được nằm sau ngày mô phỏng.' })
    }
    if (
      new Set(data.documents.map((row) => row.id)).size !== data.documents.length ||
      new Set(data.documents.map((row) => row.advanceId)).size !== data.documents.length ||
      data.documents.some((doc) => !data.entries.some((row) => row.id === doc.advanceId))
    ) {
      return reply
        .code(400)
        .send({ error: 'Chứng từ cần ID duy nhất và giao dịch gốc thuộc bản nháp.' })
    }
    if (
      data.documents.some(
        (doc) =>
          doc.kind === 'group' &&
          new Set(doc.participants.map((row) => row.id)).size !== doc.participants.length,
      )
    ) {
      return reply
        .code(400)
        .send({ error: 'Mỗi người chỉ xuất hiện một lần trong xác nhận chia phần.' })
    }
    const { requestId, revision, ...payload } = data
    const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
    try {
      return await transaction(pool, async (client) => {
        await lockDemoWalletLedger(client, owner)
        const wallet = await readWallet(client, owner)
        const last = wallet.financeStudio?.lastApply
        if (last?.requestId === requestId && last.hash === hash) return studioView(client, owner)
        if (last?.requestId === requestId || wallet.revision !== revision)
          return reply.code(409).send({
            error: 'Ví vừa thay đổi. Bản nháp được giữ; tải lại nguồn để so sánh.',
            latest: await studioView(client, owner),
          })
        const protectedIds = await repaymentEvidenceIds(client, owner, {
          replacingStudio: data.replace,
        })
        const incoming = new Map(data.entries.map((row) => [row.id, row]))
        const comparable = (row) =>
          JSON.stringify([
            row.label,
            row.amountVnd,
            new Date(row.occurredAt).toISOString(),
            row.status,
            row.memo ?? null,
            row.senderId ?? null,
            row.reference ?? null,
          ])
        const changedEvidence = wallet.transactions.filter(
          (row) =>
            row.id.startsWith('studio:') &&
            protectedIds.has(row.id) &&
            (!incoming.has(row.id) || comparable(row) !== comparable(incoming.get(row.id))),
        )
        if (changedEvidence.length)
          return reply.code(409).send({
            error:
              'Giao dịch đang làm bằng chứng đối soát không thể sửa hoặc gỡ tại Bàn thử. Giữ nguyên các dòng này trước khi áp dụng.',
            protectedIds: changedEvidence.map((row) => row.id),
          })
        const changedDocuments = (wallet.financeStudio?.documents ?? []).filter(
          (doc) =>
            protectedIds.has(doc.advanceId) &&
            JSON.stringify(studioDocument.parse(doc)) !==
              JSON.stringify(data.documents.find((next) => next.id === doc.id)),
        )
        if (changedDocuments.length)
          return reply.code(409).send({
            error: 'Chứng từ đang làm căn cứ hồ sơ phải được giữ nguyên khi nạp mẫu khác.',
          })
        if (data.replace) await archiveStudioRepayments(client, owner)
        await seedDemoWallet(client, owner, { electricityVnd: null, electricityDueDate: null })
        const balance =
          data.openingBalanceVnd === null
            ? null
            : safe(BigInt(data.openingBalanceVnd) + sum(data.entries))
        const next = wallet.revision + 1
        await client.query(
          "DELETE FROM wallet_demo_transactions WHERE recipient = $1 AND id LIKE 'studio:%'",
          [owner],
        )
        for (const row of data.entries)
          await client.query(
            `INSERT INTO wallet_demo_transactions
          (recipient,id,label,amount_vnd,occurred_at,posted_revision,reference,sender_id,memo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [
              owner,
              row.id,
              row.label,
              row.amountVnd,
              row.occurredAt,
              row.status === 'posted' ? next : null,
              row.reference ?? null,
              row.senderId ?? null,
              row.memo ?? null,
            ],
          )
        await client.query(
          `UPDATE wallet_demo_sessions SET revision=$2, balance_revision=$2, balance_vnd=$3,
          balance_recorded_at=now(), bill=$4::jsonb, finance_studio=finance_studio || $5::jsonb WHERE recipient=$1`,
          [
            owner,
            next,
            balance,
            JSON.stringify(data.bills),
            JSON.stringify({
              anchorDate: data.anchorDate,
              scenarioId: data.scenarioId,
              decisions: data.decisions,
              documents: data.documents,
              setupRequired: false,
              ...(data.replace ? { historyAssessments: {}, historyReview: null } : {}),
              ...(data.monitoringEnabled !== undefined
                ? { monitoringEnabled: data.monitoringEnabled }
                : {}),
              lastApply: { requestId, hash },
            }),
          ],
        )
        if (data.monitoringEnabled !== undefined)
          await configureMonitoring?.(client, owner, data.monitoringEnabled)
        await onWalletChange?.(client, owner)
        return studioView(client, owner)
      })
    } catch (error) {
      if (error instanceof RangeError) return reply.code(400).send({ error: error.message })
      throw error
    }
  })
}
