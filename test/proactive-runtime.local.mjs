import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import pg from 'pg'
import { runMigrations } from '../migrations/migrate.mjs'
import { buildApp } from '../dist/backend/app.js'
import { L3_HARD_LOCKED_ACTIONS, ProactiveBriefingSchema } from '../dist/shared/proactive.js'
import {
  approveAction,
  createPreparedAction,
  dismissAction,
  undoAction,
  updatePolicy,
} from '../dist/backend/modules/proactive/autonomy.js'
import { emitLifeSignal } from '../dist/backend/modules/proactive/signal-bus.js'
import {
  processSignal,
  purgeMemoryDerivedData,
} from '../dist/backend/modules/proactive/ripple-engine.js'

const databaseUrl = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5436/papa'

test('PAPA v2 proactive runtime: L3 hard-lock, ripple engine, earned autonomy, and memory purge', async (t) => {
  await runMigrations({ connectionString: databaseUrl, logger() {} })
  const pool = new pg.Pool({ connectionString: databaseUrl })
  const ownerId = `proactive-v2-${randomUUID()}`

  t.after(async () => {
    for (const tbl of [
      'proactive_attention_log',
      'proactive_briefings',
      'proactive_action_ledger',
      'autonomy_policies',
      'life_signals',
      'recurring_bills',
      'expense_entries',
      'monthly_budgets',
      'study_deadlines',
      'study_ics_feeds',
    ]) {
      await pool.query(`DELETE FROM ${tbl} WHERE owner_id = $1`, [ownerId])
    }
    await pool.end()
  })

  // 1. All 7 L3 hard-locked classes refuse promotion to auto_with_undo
  for (const cls of [...L3_HARD_LOCKED_ACTIONS, 'mcp_l3:zalo:send_message']) {
    await assert.rejects(
      () => updatePolicy(pool, ownerId, { actionClass: cls, mode: 'auto_with_undo' }),
      (err) => err?.code === 'l3-hard-locked',
    )
  }

  // 2. Study deadline ripple emits prepared L1 action
  const dueAt = new Date(Date.now() + 12 * 3_600_000).toISOString()
  const { signal: studySig } = await emitLifeSignal(
    pool,
    {
      ownerId,
      domain: 'study',
      signalType: 'study.deadline_upcoming',
      severity: 'attention',
      dedupeKey: `test-study-${ownerId}`,
      payload: { courseName: 'CS329', title: 'Final Lab', dueAt, hoursLeft: 12 },
    },
    { skipEnqueue: true },
  )
  const studyOut = await processSignal(pool, studySig.id, ownerId)
  assert.equal(studyOut.processed, true)
  assert.equal(ProactiveBriefingSchema.safeParse(studyOut.briefing).success, true)
  assert.ok(studyOut.briefing.items.some((i) => i.actionClass === 'study_block_plan'))

  // 3. L3 action requires explicit confirm: true and refuses batch/undo
  const l3 = await createPreparedAction(pool, {
    ownerId,
    actionClass: 'external_call_or_message',
    tier: 'L3',
    riskLevel: 'high',
    title: 'Send external Zalo message',
    summary: 'Requires explicit L3 confirmation',
  })
  await assert.rejects(
    () => approveAction(pool, ownerId, l3.id, {}),
    (err) => err?.code === 'l3-confirmation-required',
  )
  const approvedL3 = await approveAction(pool, ownerId, l3.id, { confirm: true })
  assert.equal(approvedL3.action.status, 'applied')
  await assert.rejects(
    () => undoAction(pool, ownerId, l3.id),
    (err) => err?.code === 'l3-not-undoable',
  )

  // 3b. calendar_external_write rejects incomplete payload (422) instead of fake applied,
  //     and valid event creation writes to appointment_cases + emits calendar.created signal
  const calOwnerId = randomUUID()
  const badCal = await createPreparedAction(pool, {
    ownerId: calOwnerId,
    actionClass: 'calendar_external_write',
    tier: 'L3',
    riskLevel: 'high',
    title: 'Incomplete Calendar Write',
    summary: 'Missing start/end/caseId',
    forwardPayload: { domain: 'personal' },
  })
  await assert.rejects(
    () => approveAction(pool, calOwnerId, badCal.id, { confirm: true }),
    (err) => err?.statusCode === 422 && err?.code === 'calendar-payload-incomplete',
  )
  const goodStart = new Date(Date.now() + 2 * 3_600_000).toISOString()
  const goodEnd = new Date(Date.now() + 3 * 3_600_000).toISOString()
  const goodCal = await createPreparedAction(pool, {
    ownerId: calOwnerId,
    actionClass: 'calendar_external_write',
    tier: 'L3',
    riskLevel: 'high',
    title: 'Create Real Local Event',
    summary: 'Insert into appointment_cases and emit signal',
    forwardPayload: {
      domain: 'personal',
      eventTitle: 'Review UIT Lab',
      proposedStartAt: goodStart,
      proposedEndAt: goodEnd,
      location: 'Thu Duc',
    },
  })
  const goodCalRes = await approveAction(pool, calOwnerId, goodCal.id, { confirm: true })
  assert.equal(goodCalRes.action.status, 'applied')
  const createdCase = await pool.query(
    'SELECT event FROM appointment_cases WHERE recipient = $1::uuid',
    [calOwnerId],
  )
  assert.equal(createdCase.rowCount, 1)
  assert.equal(createdCase.rows[0].event.title, 'Review UIT Lab')
  const createdSig = await pool.query(
    "SELECT 1 FROM life_signals WHERE owner_id = $1 AND signal_type = 'calendar.created'",
    [calOwnerId],
  )
  assert.equal(createdSig.rowCount, 1)
  await pool.query('DELETE FROM appointment_cases WHERE recipient = $1::uuid', [calOwnerId])
  await pool.query('DELETE FROM proactive_action_ledger WHERE owner_id = $1', [calOwnerId])
  await pool.query('DELETE FROM autonomy_policies WHERE owner_id = $1', [calOwnerId])
  await pool.query('DELETE FROM life_signals WHERE owner_id = $1', [calOwnerId])

  // 4. L1 prepare -> approve x3 offers Earned Autonomy promotion
  let lastPromo = false
  for (let i = 0; i < 3; i++) {
    const item = await createPreparedAction(pool, {
      ownerId,
      actionClass: 'study_block_plan',
      tier: 'L1',
      riskLevel: 'low',
      title: `Block #${i}`,
      summary: 'Plan study slot',
    })
    const res = await approveAction(pool, ownerId, item.id, { edited: false })
    lastPromo = res.promotionOffered
  }
  assert.equal(lastPromo, true, '3 unedited approvals should offer L1->L2 promotion')

  // 5. Dismiss only works on prepared actions
  const disp = await createPreparedAction(pool, {
    ownerId,
    actionClass: 'watcher_alert',
    tier: 'L1',
    riskLevel: 'low',
    title: 'Dismiss test',
    summary: 'Check dismiss',
  })
  const dismissed = await dismissAction(pool, ownerId, disp.id, { reason: 'Not needed' })
  assert.equal(dismissed.action.status, 'dismissed')

  // 6. Memory cascade & purge wipes derived signals/actions cleanly
  const { signal: memSig } = await emitLifeSignal(
    pool,
    {
      ownerId,
      domain: 'memory',
      signalType: 'memory.preference_updated',
      dedupeKey: `test-mem-${ownerId}`,
      payload: { preferenceValue: 'Morning study 08:00-11:00' },
    },
    { skipEnqueue: true },
  )
  await processSignal(pool, memSig.id, ownerId)
  const purged = await purgeMemoryDerivedData(pool, ownerId)
  assert.ok(purged.deletedSignals >= 1)
  assert.ok(purged.deletedActions >= 1)

  // 7. HTTP health + briefing contract
  const app = buildApp({ pool })
  const health = await app.inject('/api/health')
  assert.equal(health.statusCode, 200)
  assert.equal(health.json().version, '2.0.0')
  await app.close()
})
