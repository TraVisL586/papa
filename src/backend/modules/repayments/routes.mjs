import { repaymentReasonCode } from './reconcile.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  fastDemoPolling,
  financeLocalDemoEnabled,
  financeSandboxEnabled,
} from '../../platform/demo-mode.ts'
import { transaction } from '../../platform/transaction.mjs'
import { backgroundRunFailures, recordRun, updateRun } from '../../platform/jobs/repository.js'
import {
  lockDemoWalletLedger,
  readDemoTransactions,
  removeDemoTransactions,
  seedDemoWallet,
  upsertDemoTransaction,
} from '../wallet/ledger.mjs'
import { demoInput, hour, makeDemo } from './demo.mjs'
import { reconcileRepayment } from './reconcile.mjs'
import { readWallet } from '../wallet/routes.mjs'
import { financeClock } from '../wallet/history-analysis.mjs'
import {
  createFinanceHistoryDecision,
  validateFinanceJudgments,
} from '../agent/subagents/finance/history-decision.mjs'
import { documentedCandidate, historyRepaymentEvidence } from '../wallet/studio-documents.mjs'
import { repaymentMessage } from './notice.mjs'
import { repaymentWidget } from './widgets.mjs'
import {
  shouldAskRepayment,
  historyAssessmentKey,
  detectionPolicyVersion,
} from './follow-up-policy.mjs'

const queue = 'finance-repayment-reviews'
const caseId = z.string().uuid()
const actionSchema = z
  .object({
    revision: z.number().int().safe().nonnegative(),
    action: z.enum(['settled', 'missing', 'later']),
  })
  .strict()
const reviewInput = z
  .object({
    elapsedHours: z.number().int().min(0).max(336),
    caseId: caseId.optional(),
  })
  .strict()
const pathFor = (id) => '/tai-chinh/doi-soat/' + id
const money = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' })
const missingCase = { error: 'Không tìm thấy hồ sơ trong phiên này.' }
const unavailable = { error: 'Đối soát thử chưa sẵn sàng trên PostgreSQL.' }

function draftFor(row) {
  if (row.status !== 'missing') return null
  if (row.evidence.kind === 'memo') {
    return 'Bạn xem giúp khoản mình đã chuyển trước. Nếu có tiền chuyển lại, bạn gửi giúp mình thông tin để đối chiếu nhé.'
  }
  if (row.evidence.kind === 'rental') {
    return (
      'Mình đã trả đồ theo ' +
      (row.evidence.documents?.[0]?.returnConfirmationId ?? 'xác nhận trả đồ') +
      '. Biên nhận hẹn hoàn ' +
      money.format(row.evidence.expectedVnd) +
      ' trước ' +
      row.evidence.dueAt +
      '. Bạn kiểm tra giúp tình trạng hoàn cọc nhé.'
    )
  }
  if (row.evidence.kind === 'invoice') {
    const doc = row.evidence.documents[0]
    return (
      'Bản kê nháp · ' +
      doc.workLabel +
      ' · Hóa đơn ' +
      doc.invoiceId +
      ' · ' +
      money.format(doc.amountVnd) +
      ' · Tham chiếu ' +
      doc.reference +
      '. Người dùng xem lại và tự nộp; PAPA chưa gửi hoặc nộp thay.'
    )
  }
  return 'Hôm trước mình trả trước tiền ăn cho cả nhóm. Mọi người kiểm tra giúp xem đã chuyển lại phần của mình chưa nhé. Nếu đã chuyển rồi, cho mình xin mã giao dịch để kiểm tra lại.'
}

async function view(db, row, now = Date.now(), snapshot) {
  if (row.archived_view) return row.archived_view
  if (row.scenario === null)
    now = financeClock(
      snapshot?.wallet ?? (await readWallet(db, row.recipient)),
      new Date(now),
    ).valueOf()
  const effectiveNow = now + Number(row.clock_offset_ms)
  const transfers = snapshot?.wallet.transactions ?? (await readDemoTransactions(db, row.recipient))
  const archivedReference =
    row.reference !== null &&
    (snapshot
      ? snapshot.archivedReferences.has(row.reference)
      : (
          await db.query(
            `SELECT 1 FROM finance_repayment_cases
    WHERE recipient = $1 AND reference = $2 AND archived_view IS NOT NULL LIMIT 1`,
            [row.recipient, row.reference],
          )
        ).rowCount !== 0)
  const evidence = row.scenario === null ? historyRepaymentEvidence(row.evidence) : row.evidence
  const result = reconcileRepayment(evidence, transfers, effectiveNow, archivedReference)
  // A ledger posting can invalidate a decision even when the case row itself has not changed.
  const revision = parseInt(
    createHash('sha256')
      .update(JSON.stringify([row.id, row.revision, result]))
      .digest('hex')
      .slice(0, 12),
    16,
  )
  const { kind, advance, expectedVnd, dueAt, reviewReason } = evidence
  return {
    id: row.id,
    path: pathFor(row.id),
    revision,
    status: row.status,
    source: 'simulated',
    kind,
    advance,
    expectedVnd,
    dueAt,
    reviewReason,
    reviewAt: row.review_at,
    reminderAt: row.review_at,
    ...result,
    documents: evidence.documents ?? [],
    draft: draftFor({ ...row, evidence }),
    ...(row.scenario === null && ['memo', 'group'].includes(kind)
      ? {
          detection: {
            state: ['missing', 'settled'].includes(row.status)
              ? 'verified'
              : row.evidence.detection?.policyVersion !== detectionPolicyVersion
                ? 'needs_revalidation'
                : row.evidence.detection.choice === 'review_receivable'
                  ? 'verified'
                  : 'rejected',
            assessment: row.evidence.detection ?? null,
          },
        }
      : {}),
  }
}

/** Call under the wallet ledger lock so Studio cannot invalidate another flow's evidence. */
export async function repaymentEvidenceIds(client, recipient, options = {}) {
  const { rows } = await client.query(
    'SELECT * FROM finance_repayment_cases WHERE recipient = $1 AND archived_view IS NULL',
    [recipient],
  )
  const ids = new Set()
  function collect(value) {
    if (Array.isArray(value)) {
      for (const item of value) collect(item)
    } else if (value && typeof value === 'object') {
      if (typeof value.id === 'string') ids.add(value.id)
      for (const item of Object.values(value)) collect(item)
    }
  }
  for (const row of rows) {
    if (options.replacingStudio && row.advance_id.startsWith('studio:')) continue
    if (
      row.scenario === null &&
      row.status === 'pending' &&
      row.evidence.kind === 'memo' &&
      row.evidence.detection?.policyVersion === detectionPolicyVersion &&
      row.evidence.detection.choice !== 'review_receivable'
    )
      continue
    ids.add(row.advance_id)
    for (const id of row.fixture_ids) ids.add(id)
    collect(row.evidence)
    collect(await view(client, row))
  }
  return ids
}

/** Freeze old Studio evidence before replacing its ledger; caller holds the wallet lock. */
export async function archiveStudioRepayments(client, recipient) {
  const { rows } = await client.query(
    `SELECT * FROM finance_repayment_cases
    WHERE recipient=$1 AND advance_id LIKE 'studio:%' AND archived_view IS NULL FOR UPDATE`,
    [recipient],
  )
  for (const row of rows) {
    const snapshot = { ...(await view(client, row)), status: 'archived', draft: null }
    await client.query(
      'UPDATE finance_repayment_cases SET archived_view=$2, revision=revision+1 WHERE id=$1',
      [row.id, snapshot],
    )
  }
}

export async function readRepayment(pool, recipient, id) {
  if (!pool || !caseId.safeParse(id).success) return null
  return transaction(pool, async (client) => {
    await lockDemoWalletLedger(client, recipient)
    return readRepaymentInTransaction(client, recipient, id)
  }).catch((error) => {
    if (error.code === '42P01') return null
    throw error
  })
}

export async function readRepaymentInTransaction(client, recipient, id) {
  if (!caseId.safeParse(id).success) return null
  const {
    rows: [row],
  } = await client.query('SELECT * FROM finance_repayment_cases WHERE id = $1 AND recipient = $2', [
    id,
    recipient,
  ])
  return row ? view(client, row) : null
}

export async function readRepaymentAgentContext(pool, recipient, id, transactionId) {
  const record = await readRepayment(pool, recipient, id)
  if (!record) return null
  return repaymentAgentContext(record, transactionId)
}

export function repaymentAgentContext(record, transactionId) {
  const {
    kind,
    advance,
    participants,
    expectedVnd,
    dueAt,
    reviewAt,
    reviewReason,
    receivedVnd,
    remainingVnd,
    matched,
    needsReview,
    pending,
    unassigned = [],
  } = record
  const evidence = (entries) =>
    entries
      .slice(0, 12)
      .map(({ id, amountVnd, occurredAt, status, label, memo, senderId, reference, reason }) => ({
        id,
        amountVnd,
        occurredAt,
        status,
        label,
        memo,
        senderId,
        reference,
        hasReference: Boolean(reference),
        reason,
        reasonCode: repaymentReasonCode(reason),
      }))
  const groups = { matched, needsReview, pending, unassigned }
  const selectedGroup =
    transactionId &&
    Object.entries(groups).find(([, entries]) =>
      entries.some((entry) => entry.id === transactionId),
    )
  if (transactionId && !selectedGroup) return null
  const selectedTransaction = selectedGroup && {
    ...evidence([selectedGroup[1].find((entry) => entry.id === transactionId)])[0],
    group: selectedGroup[0],
  }
  return {
    caseVersion: record.revision,
    facts: {
      reconciliation: {
        source: 'test',
        value: {
          source: 'simulated',
          currency: 'VND',
          kind,
          status: record.status,
          advance: {
            id: advance.id,
            label: advance.label,
            memo: advance.memo,
            reference: advance.reference,
            amountVnd: advance.amountVnd,
            occurredAt: advance.occurredAt,
          },
          participants,
          expectedVnd,
          dueAt,
          reviewAt,
          reviewReason,
          receivedVnd,
          remainingVnd,
          documents: record.documents,
          selectedTransaction: selectedTransaction || undefined,
          detection: record.detection ?? null,
          availableDecisions:
            (!record.detection || record.detection.state === 'verified') &&
            ['pending', 'missing'].includes(record.status)
              ? kind === 'invoice'
                ? ['Đã nộp', 'Gom hóa đơn', 'Nhắc sau']
                : kind === 'rental'
                  ? ['Đã nhận đủ', 'Soạn tin hỏi', 'Nhắc sau']
                  : ['Đã nhận đủ', 'Còn thiếu', 'Nhắc sau']
              : [],
          unassigned: evidence(unassigned),
          matched: evidence(matched),
          needsReview: evidence(needsReview),
          pending: evidence(pending),
          counts: {
            matched: matched.length,
            needsReview: needsReview.length,
            pending: pending.length,
            unassigned: unassigned.length,
          },
        },
      },
    },
    recentMessages: [],
    missingFacts: ['expectedVnd', 'dueAt', 'remainingVnd'].filter((key) => record[key] === null),
  }
}

export function registerRepayments(
  app,
  guest,
  services,
  { historyDecision, onConfirmedDecision, onSettled } = {},
) {
  const { pool, boss, publishNotice, registerCaseType } = services ?? {}
  const localDemo = financeLocalDemoEnabled()
  const enabled = localDemo || financeSandboxEnabled()
  const decideHistory = historyDecision ?? createFinanceHistoryDecision()
  if (!pool || !boss || !publishNotice || !registerCaseType) {
    const disabled = (_request, reply) => reply.code(503).send(unavailable)
    app.get('/api/repayments/:id', disabled)
    app.post('/api/repayments/demo', disabled)
    app.post('/api/repayments/demo/review', disabled)
    app.post('/api/repayments/:id/decision', disabled)
    return
  }

  registerCaseType('repayment', {
    path: pathFor,
    async present(recipient, id) {
      const record = await readRepayment(pool, recipient, id)
      return record ? repaymentMessage(record) : null
    },
    async presentMany(recipient, ids) {
      return transaction(pool, async (client) => {
        await lockDemoWalletLedger(client, recipient)
        const wallet = await readWallet(client, recipient)
        const { rows } = await client.query(
          'SELECT * FROM finance_repayment_cases WHERE recipient=$1 AND id=ANY($2::uuid[])',
          [recipient, ids],
        )
        const { rows: archived } = await client.query(
          'SELECT DISTINCT reference FROM finance_repayment_cases WHERE recipient=$1 AND archived_view IS NOT NULL AND reference IS NOT NULL',
          [recipient],
        )
        const snapshot = {
          wallet,
          archivedReferences: new Set(archived.map((row) => row.reference)),
        }
        const result = {}
        for (const row of rows)
          result[row.id] = repaymentMessage(await view(client, row, Date.now(), snapshot))
        return result
      })
    },
    async owns(client, recipient, id) {
      const result = await client.query(
        'SELECT 1 FROM finance_repayment_cases WHERE recipient = $1 AND id = $2',
        [recipient, id],
      )
      return Boolean(result.rowCount)
    },
  })

  app.get('/api/repayments/:id', async (request, reply) => {
    const record = await readRepayment(pool, guest(request, reply), request.params.id)
    return record ?? reply.code(404).send(missingCase)
  })
  app.get('/api/repayments/:id/widget', async (request, reply) => {
    const record = await readRepayment(pool, guest(request, reply), request.params.id)
    if (!record) return reply.code(404).send(missingCase)
    const widget = repaymentWidget(record)
    return widget
      ? { widget }
      : reply.code(503).send({ error: 'Chưa dựng được thẻ từ hồ sơ hiện tại.' })
  })
  if (!enabled) {
    const disabled = (_request, reply) =>
      reply.code(503).send({ error: 'Kịch bản đối soát chưa bật ở môi trường này.' })
    app.post('/api/repayments/demo', disabled)
    app.post('/api/repayments/demo/review', disabled)
    app.post('/api/repayments/:id/decision', disabled)
    return
  }

  async function insert(
    client,
    { id, recipient, scenario = null, config = null, evidence, reviewAt, fixtureIds = [] },
  ) {
    const {
      rows: [row],
    } = await client.query(
      `INSERT INTO finance_repayment_cases
      (id, recipient, scenario, config, advance_id, reference, evidence, review_at, fixture_ids)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING RETURNING *`,
      [
        id,
        recipient,
        scenario,
        config,
        evidence.advance.id,
        evidence.advance.reference,
        evidence,
        reviewAt,
        fixtureIds,
      ],
    )
    return row
  }

  async function enqueue(
    client,
    row,
    startAfter = new Date(row.review_at.valueOf() - Number(row.clock_offset_ms)),
  ) {
    const jobId = await boss.send(
      queue,
      { id: row.id, recipient: row.recipient, milestone: row.review_at.toISOString() },
      {
        startAfter,
        retryLimit: 3,
        retryDelay: 5,
        deadLetter: backgroundRunFailures,
        db: { executeSql: (sql, values) => client.query(sql, values) },
      },
    )
    if (!jobId) throw new Error('Không xếp được lịch đối soát thử.')
    await recordRun(client, {
      ownerId: row.recipient,
      kind: 'repayment-review',
      key: jobId,
      resourceId: row.id,
      scheduledAt: startAfter,
      queue,
      jobId,
    })
  }

  async function runReview(client, row, now) {
    if (
      row.advance_id.startsWith('studio:') &&
      (await readWallet(client, row.recipient)).financeStudio?.monitoringEnabled === false
    )
      return

    if (row.scenario === null)
      now = financeClock(await readWallet(client, row.recipient), new Date(now)).valueOf()
    const current = await view(client, row, now)
    if (
      row.archived_view ||
      row.status === 'settled' ||
      row.reviewed_milestone?.valueOf() === row.review_at.valueOf() ||
      now + Number(row.clock_offset_ms) < row.review_at.valueOf() ||
      !shouldAskRepayment(current)
    )
      return
    const title =
      row.evidence.kind === 'invoice'
        ? 'Hóa đơn công tác đang chờ nộp'
        : row.evidence.kind === 'rental'
          ? 'Kiểm tra hoàn cọc sau khi trả đồ'
          : row.evidence.kind === 'group'
            ? 'Kiểm tra khoản ứng tiền nhóm'
            : 'Xem lại khoản đã chuyển trước'
    const presentation = repaymentMessage(current)
    const { noticeId } = await publishNotice(client, {
      sessionId: row.recipient,
      caseKind: 'repayment',
      caseId: row.id,
      dedupeKey: 'repayment:' + row.id + ':' + row.review_at.toISOString(),
      title,
      body: '[Mô phỏng] ' + presentation.message,
      path: pathFor(row.id),
    })
    await client.query(
      'UPDATE finance_repayment_cases SET reviewed_milestone = review_at WHERE id = $1',
      [row.id],
    )
    return noticeId
  }

  app.addHook('onReady', async () => {
    await boss.createQueue(queue)
    if (process.env.PAPA_WORKER === '0') return
    await boss.work(
      queue,
      {
        pollingIntervalSeconds:
          process.env.NODE_ENV === 'production' ? (fastDemoPolling() ? 2 : 15) : 1,
      },
      async ([job]) => {
        const { id, recipient, milestone } = job.data
        const run = { ownerId: recipient, kind: 'repayment-review', key: job.id, resourceId: id }
        await transaction(pool, async (client) => {
          await lockDemoWalletLedger(client, recipient)
          const {
            rows: [row],
          } = await client.query(
            `SELECT * FROM finance_repayment_cases
          WHERE id = $1 AND recipient = $2 AND status <> 'settled' AND archived_view IS NULL FOR UPDATE`,
            [id, recipient],
          )
          await recordRun(client, { ...run, scheduledAt: new Date(), queue, jobId: job.id })
          if (!row || (milestone && row.review_at.toISOString() !== milestone)) {
            await updateRun(client, run, { state: 'completed', reason: 'repayment-no-longer-due' })
            return
          }
          const noticeId = await runReview(client, row, Date.now())
          await updateRun(client, run, {
            state: 'completed',
            noticeId,
            reason: noticeId ? undefined : 'repayment-no-longer-due',
          })
        })
      },
    )
    const discoveryQueue = 'finance-history-discovery'
    const discoveryPageSize = 100
    await boss.createQueue(discoveryQueue)
    await boss.work(discoveryQueue, { pollingIntervalSeconds: 1 }, async (jobs) => {
      for (const job of jobs) {
        if (job.data.recipient) {
          const run = {
            ownerId: job.data.recipient,
            kind: 'repayment-review',
            key: `history:${job.id}`,
            resourceId: job.data.recipient,
          }
          await recordRun(pool, {
            ...run,
            scheduledAt: new Date(),
            queue: discoveryQueue,
            jobId: job.id,
          })
          await updateRun(pool, run, { state: 'running' })
          try {
            await discoverHistory(job.data.recipient)
            await updateRun(pool, run, { state: 'completed' })
          } catch (error) {
            await updateRun(pool, run, { state: 'failed', reason: 'history-discovery-failed' })
            throw error
          }
        } else {
          const after = typeof job.data.after === 'string' ? job.data.after : ''
          const { rows } = await pool.query(
            `SELECT recipient FROM wallet_demo_sessions
             WHERE ($1 = '' OR recipient > $1)
             ORDER BY recipient
             LIMIT $2`,
            [after, discoveryPageSize],
          )
          for (const row of rows) {
            await boss.send(
              discoveryQueue,
              { recipient: row.recipient },
              {
                retryLimit: 3,
                retryDelay: 5,
                deadLetter: backgroundRunFailures,
              },
            )
          }
          if (rows.length === discoveryPageSize) {
            const nextCursor = rows[rows.length - 1].recipient
            await boss.send(
              discoveryQueue,
              { after: nextCursor },
              {
                retryLimit: 3,
                retryDelay: 5,
                deadLetter: backgroundRunFailures,
                singletonKey: `history-page:${nextCursor}`,
              },
            )
          }
        }
      }
    })
    await boss.schedule(discoveryQueue, '*/15 * * * *', {})
  })

  async function discoverHistory(recipient) {
    // Never hold a DB transaction or ledger lock while awaiting the model.
    const snapshot = await transaction(pool, async (client) => {
      await lockDemoWalletLedger(client, recipient)
      const wallet = await readWallet(client, recipient)
      if (wallet.financeStudio?.monitoringEnabled === false) return null
      const { rows } = await client.query(
        'SELECT advance_id, scenario, status, archived_view, evidence FROM finance_repayment_cases WHERE recipient=$1',
        [recipient],
      )
      const clock = financeClock(wallet).valueOf()
      for (const document of wallet.financeStudio?.documents ?? []) {
        if (document.kind === 'group') continue // Group receipts must go through Finance Decision with the original outgoing.
        const candidate = documentedCandidate(
          document,
          wallet.transactions.find((row) => row.id === document.advanceId),
          clock,
        )
        if (!candidate) continue
        const {
          rows: [previous],
        } = await client.query(
          `SELECT * FROM finance_repayment_cases
          WHERE recipient=$1 AND advance_id=$2 FOR UPDATE`,
          [recipient, document.advanceId],
        )
        let row
        if (!previous) row = await insert(client, { id: randomUUID(), recipient, ...candidate })
        else if (
          previous.scenario === null &&
          previous.evidence.kind === 'memo' &&
          previous.status !== 'settled' &&
          !previous.archived_view &&
          !previous.evidence.documents?.length
        ) {
          // Confirmed source may arrive after the initial history-only review. Preserve ID and decisions.
          const updated = await client.query(
            `UPDATE finance_repayment_cases SET evidence=$2, review_at=$3,
            revision=revision+1, reviewed_milestone=NULL WHERE id=$1 RETURNING *`,
            [previous.id, candidate.evidence, candidate.reviewAt],
          )
          row = updated.rows[0]
        }
        if (row)
          await enqueue(client, row, candidate.reviewAt.valueOf() <= clock ? new Date() : undefined)
      }
      return {
        wallet,
        existing: new Set(
          rows
            .filter(
              (row) =>
                row.scenario !== null ||
                ['settled', 'missing'].includes(row.status) ||
                row.archived_view ||
                !['memo', 'group'].includes(row.evidence.kind),
            )
            .map((row) => row.advance_id),
        ),
      }
    })
    if (!snapshot) return
    const { wallet, existing } = snapshot
    const now = financeClock(wallet).valueOf()
    const assessments = wallet.financeStudio?.historyAssessments ?? {}
    const allReturns = wallet.transactions.filter(
      (row) => row.amountVnd > 0 && Date.parse(row.occurredAt) <= now,
    )
    const recentReturns = [...allReturns]
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
      .slice(0, 20)
    const modelName = process.env.PAPA_FINANCE_DECISION_MODEL?.trim() || 'gemini-decision-1'
    const fingerprint = (row) =>
      historyAssessmentKey(row, {
        recentReturns: allReturns,
        modelName,
        sourceDocuments: wallet.financeStudio?.documents ?? [],
      })
    const candidates = wallet.transactions
      .filter(
        (row) =>
          row.status === 'posted' &&
          row.amountVnd < 0 &&
          Date.parse(row.occurredAt) <= now &&
          !existing.has(row.id) &&
          !(wallet.financeStudio?.documents ?? []).some(
            (doc) => doc.kind !== 'group' && doc.advanceId === row.id,
          ) &&
          assessments[row.id]?.hash !== fingerprint(row),
      )
      .slice(0, 30)
    if (!candidates.length) return
    let judgments
    try {
      judgments = validateFinanceJudgments(
        await decideHistory(
          {
            purpose:
              'Rà khoản trả trước từ lịch sử đã cấp quyền, chuẩn bị đối soát trước khi hỏi người dùng.',
            asOf: new Date(now).toISOString(),
            walletRevision: wallet.revision,
            candidates,
            recentReturns,
            knownBills: wallet.bills,
            sourceDocuments: (wallet.financeStudio?.documents ?? []).filter(
              (doc) =>
                doc.kind === 'group' &&
                doc.confirmedByUser === true &&
                candidates.some((row) => row.id === doc.advanceId),
            ),
          },
          AbortSignal.timeout(8000),
        ),
        candidates,
      )
    } catch (error) {
      const errorCode = /^finance_decision_[a-z0-9_]+$/.test(error?.message ?? '')
        ? error.message
        : 'finance_decision_incomplete'
      app.log.warn({ errorCode }, 'Finance history Decision did not complete')
      await pool.query(
        `UPDATE wallet_demo_sessions SET finance_studio=jsonb_set(finance_studio,'{historyReview}',
        $2::jsonb) WHERE recipient=$1 AND revision=$3`,
        [
          recipient,
          JSON.stringify({
            status: 'unavailable',
            errorCode,
            revision: wallet.revision,
            message:
              'Lượt đọc ngữ cảnh chưa hoàn tất. Hệ thống sẽ thử lại; chưa kết luận có hoặc không có khoản cần thu.',
          }),
          wallet.revision,
        ],
      )
      throw new Error('finance_history_decision_unavailable')
    }
    await transaction(pool, async (client) => {
      await lockDemoWalletLedger(client, recipient)
      const current = await readWallet(client, recipient)
      if (current.financeStudio?.monitoringEnabled === false) return
      if (current.revision !== wallet.revision) throw new Error('finance_history_source_changed')
      const saved = { ...(current.financeStudio?.historyAssessments ?? {}) }
      for (const judgment of judgments) {
        const transfer = candidates.find((row) => row.id === judgment.id)
        saved[judgment.id] = { ...judgment, hash: fingerprint(transfer), model: modelName }
        const detection = {
          ...judgment,
          policyVersion: detectionPolicyVersion,
          model: modelName,
          sourceHash: fingerprint(transfer),
          assessedAt: new Date().toISOString(),
        }
        const {
          rows: [previous],
        } = await client.query(
          `SELECT * FROM finance_repayment_cases
          WHERE recipient=$1 AND advance_id=$2 FOR UPDATE`,
          [recipient, transfer.id],
        )
        // Decision chooses whether to review; numeric targets are sourced only from explicit confirmation.
        const groupSource = (current.financeStudio?.documents ?? []).find(
          (doc) =>
            doc.kind === 'group' && doc.advanceId === transfer.id && doc.confirmedByUser === true,
        )
        const confirmed = groupSource && documentedCandidate(groupSource, transfer, now)
        const candidate = confirmed ?? {
          evidence: {
            kind: 'memo',
            advance: {
              id: transfer.id,
              label: transfer.label,
              amountVnd: -transfer.amountVnd,
              occurredAt: transfer.occurredAt,
              memo: transfer.memo,
              reference: transfer.reference,
            },
            participants: [],
            expectedVnd: null,
            dueAt: null,
            reviewReason: 'Rà sau 72 giờ kể từ giao dịch vì chưa có hạn xác nhận',
          },
          reviewAt: new Date(Date.parse(transfer.occurredAt) + 72 * hour),
        }
        candidate.evidence = { ...candidate.evidence, detection }
        if (
          previous &&
          previous.scenario === null &&
          ['memo', 'group'].includes(previous.evidence.kind) &&
          previous.status !== 'settled' &&
          !previous.archived_view
        ) {
          const {
            rows: [updated],
          } = await client.query(
            `UPDATE finance_repayment_cases
            SET evidence=$2, review_at=$3, revision=revision+1 WHERE id=$1 RETURNING *`,
            [previous.id, candidate.evidence, candidate.reviewAt],
          )
          if (judgment.choice === 'review_receivable')
            await enqueue(
              client,
              updated,
              updated.review_at.valueOf() <= now ? new Date() : undefined,
            )
          continue
        }
        if (judgment.choice !== 'review_receivable') continue
        const row = await insert(client, { id: randomUUID(), recipient, ...candidate })
        if (row)
          await enqueue(client, row, candidate.reviewAt.valueOf() <= now ? new Date() : undefined)
      }
      await client.query(
        `UPDATE wallet_demo_sessions SET finance_studio=finance_studio || $2::jsonb WHERE recipient=$1`,
        [
          recipient,
          JSON.stringify({
            historyAssessments: saved,
            historyReview: {
              status: 'checked',
              revision: wallet.revision,
              reviewedTransactions: Object.keys(saved).length,
              model: modelName,
            },
          }),
        ],
      )
      if (candidates.length === 30) await enqueueDiscovery(client, recipient)
    })
  }
  async function enqueueDiscovery(client, recipient) {
    await boss.send(
      'finance-history-discovery',
      { recipient },
      {
        priority: 10,
        retryLimit: 3,
        retryDelay: 5,
        retryBackoff: true,
        db: { executeSql: (sql, values) => client.query(sql, values) },
      },
    )
  }

  async function available(reply, action) {
    try {
      return await action()
    } catch (error) {
      if (error.code === '42P01') return reply.code(503).send(unavailable)
      throw error
    }
  }

  app.post('/api/repayments/demo', (request, reply) =>
    available(reply, async () => {
      const recipient = guest(request, reply)
      const input = demoInput.safeParse(request.body ?? {})
      if (!input.success) return reply.code(400).send({ error: 'Thông tin kịch bản không hợp lệ.' })
      const { reset, ...config } = input.data
      if (
        !localDemo &&
        (reset ||
          config.scenario !== 'group' ||
          config.elapsedHours !== 0 ||
          config.expectedVnd !== undefined ||
          config.dueAt !== undefined)
      ) {
        return reply.code(400).send({ error: 'Bản demo online dùng kịch bản ứng nhóm cố định.' })
      }
      return transaction(pool, async (client) => {
        await lockDemoWalletLedger(client, recipient)
        const {
          rows: [previous],
        } = await client.query(
          `SELECT *, config = $2::jsonb AS same_config
        FROM finance_repayment_cases WHERE recipient = $1 AND scenario IS NOT NULL AND archived_view IS NULL FOR UPDATE`,
          [recipient, config],
        )
        if (previous?.same_config && !reset) return view(client, previous)
        if (previous && !reset) {
          return reply.code(409).send({
            error: 'Đã có kịch bản thử. Xác nhận thay kịch bản trước khi nạp bộ dữ liệu khác.',
          })
        }
        const now = Date.now()
        if (previous) {
          const active = await view(client, previous, now)
          const snapshot = {
            ...active,
            revision: active.revision + 1,
            status: 'archived',
            draft: null,
          }
          await client.query(
            'UPDATE finance_repayment_cases SET archived_view = $2 WHERE id = $1',
            [previous.id, snapshot],
          )
          await removeDemoTransactions(client, recipient, previous.fixture_ids)
        }
        const id = randomUUID()
        const { evidence, reviewAt, transfers } = makeDemo(id, config, now)
        const fixtureTotal = transfers.reduce((sum, transfer) => sum + transfer.amountVnd, 0)
        const todayVn = new Date(now + 7 * hour).toISOString().slice(0, 10)
        await seedDemoWallet(client, recipient, {
          balanceVnd: 500000 - fixtureTotal,
          electricityVnd: 350000,
          electricityDueDate: todayVn,
        })
        for (const transfer of transfers) await upsertDemoTransaction(client, recipient, transfer)
        const row = await insert(client, {
          id,
          recipient,
          ...config,
          config,
          evidence,
          reviewAt,
          fixtureIds: transfers.map((x) => x.id),
        })
        if (!row) throw new Error('Không tạo được hồ sơ đối soát thử.')
        await enqueue(client, row)
        return view(client, row, now)
      })
    }),
  )

  app.post('/api/repayments/demo/review', (request, reply) =>
    available(reply, async () => {
      const recipient = guest(request, reply)
      const input = reviewInput.safeParse(request.body)
      if (!input.success || (!localDemo && ![71, 72].includes(input.data.elapsedHours))) {
        return reply.code(400).send({ error: 'Mốc rà thử không hợp lệ.' })
      }
      return transaction(pool, async (client) => {
        await lockDemoWalletLedger(client, recipient)
        const {
          rows: [row],
        } = await client.query(
          `SELECT * FROM finance_repayment_cases
        WHERE recipient = $1 AND archived_view IS NULL AND ($2::uuid IS NULL OR id = $2::uuid)
        ORDER BY scenario IS NULL, review_at DESC LIMIT 1 FOR UPDATE`,
          [recipient, input.data.caseId ?? null],
        )
        if (!row) return reply.code(404).send(missingCase)
        const now = Date.now()
        const target = Date.parse(row.evidence.advance.occurredAt) + input.data.elapsedHours * hour
        // Shift this case only. The worker still runs on the real queue and the clock cannot go backward.
        const offset = Math.max(0, Number(row.clock_offset_ms), target - now)
        if (offset === Number(row.clock_offset_ms)) return view(client, row, now)
        const {
          rows: [updated],
        } = await client.query(
          `UPDATE finance_repayment_cases
        SET clock_offset_ms = $2 WHERE id = $1 RETURNING *`,
          [row.id, offset],
        )
        if (
          updated.status !== 'settled' &&
          updated.reviewed_milestone?.valueOf() !== updated.review_at.valueOf()
        ) {
          const next = Math.max(now, updated.review_at.valueOf() - offset)
          await enqueue(client, updated, new Date(next))
        }
        return view(client, updated, now)
      })
    }),
  )

  app.post('/api/repayments/:id/decision', (request, reply) =>
    available(reply, async () => {
      const recipient = guest(request, reply)
      const id = caseId.safeParse(request.params.id)
      if (!id.success) return reply.code(404).send(missingCase)
      const input = actionSchema.safeParse(request.body)
      if (!input.success)
        return reply.code(400).send({ error: 'Quyết định đối soát không hợp lệ.' })
      const { revision, action } = input.data
      return transaction(pool, async (client) => {
        await lockDemoWalletLedger(client, recipient)
        const {
          rows: [row],
        } = await client.query(
          `SELECT * FROM finance_repayment_cases
        WHERE id = $1 AND recipient = $2 FOR UPDATE`,
          [id.data, recipient],
        )
        if (!row) return reply.code(404).send(missingCase)
        const now =
          row.scenario === null
            ? financeClock(await readWallet(client, recipient)).valueOf()
            : Date.now()
        const current = await view(client, row, now)
        if (
          current.revision !== revision ||
          row.status === 'settled' ||
          row.archived_view ||
          (current.detection && current.detection.state !== 'verified')
        ) {
          return reply
            .code(409)
            .send({ error: 'Hồ sơ đã thay đổi. Bạn xem lại nhé.', case: current })
        }
        const later = action === 'later'
        const reviewAt = later
          ? new Date(now + Number(row.clock_offset_ms) + 24 * hour)
          : row.review_at
        const evidence = later
          ? { ...row.evidence, reviewReason: 'Rà lại sau 24 giờ theo lựa chọn Nhắc sau' }
          : row.evidence
        const {
          rows: [updated],
        } = await client.query(
          `UPDATE finance_repayment_cases
        SET revision = revision + 1, status = $2, review_at = $3, evidence = $4 WHERE id = $1 RETURNING *`,
          [row.id, later ? row.status : action, reviewAt, evidence],
        )
        await client.query(
          `INSERT INTO finance_repayment_decisions (case_id, revision, action) VALUES ($1, $2, $3)`,
          [row.id, updated.revision, action],
        )
        if (onConfirmedDecision) {
          await client.query('SAVEPOINT finance_adaptive_review')
          try {
            await onConfirmedDecision(client, recipient, row.id, updated.revision)
          } catch {
            await client.query('ROLLBACK TO SAVEPOINT finance_adaptive_review')
            app.log.warn('Finance adaptive enqueue unavailable')
          }
          await client.query('RELEASE SAVEPOINT finance_adaptive_review')
        }
        if (action === 'settled' && onSettled) {
          await onSettled(client, recipient, updated)
        }
        if (later) await enqueue(client, updated)
        return view(client, updated, now)
      })
    }),
  )

  const onTransaction = async (client, recipient, transfer) => {
    const now = financeClock(await readWallet(client, recipient)).valueOf()
    if (transfer.amountVnd < 0 && (transfer.status !== 'posted' || !transfer.reference)) return
    const { rows } = await client.query(
      `SELECT * FROM finance_repayment_cases
      WHERE recipient = $1 AND status <> 'settled' AND archived_view IS NULL
        AND review_at <= to_timestamp(($2::bigint + clock_offset_ms) / 1000.0)
        AND reviewed_milestone IS DISTINCT FROM review_at
        AND ($3::text IS NULL OR reference = $3)`,
      [recipient, now, transfer.reference],
    )
    for (const row of rows) await enqueue(client, row, new Date(now))
  }
  onTransaction.onLedgerChange = async (client, recipient) => {
    const wallet = await readWallet(client, recipient)
    const now = financeClock(wallet).valueOf()
    await enqueueDiscovery(client, recipient)
    const { rows } = await client.query(
      `SELECT * FROM finance_repayment_cases WHERE recipient=$1
      AND scenario IS NULL AND archived_view IS NULL AND status <> 'settled'
      AND reviewed_milestone IS DISTINCT FROM review_at AND review_at <= to_timestamp($2::double precision / 1000)`,
      [recipient, now],
    )
    for (const row of rows) await enqueue(client, row, new Date())
  }
  return onTransaction
}
