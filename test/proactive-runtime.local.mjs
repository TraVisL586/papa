import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import Fastify from 'fastify'
import pg from 'pg'
import { runMigrations } from '../migrations/migrate.mjs'
import { buildApp } from '../dist/backend/app.js'
import {
  DEMO_SCENARIO_IDS,
  L3_HARD_LOCKED_ACTIONS,
  ProactiveBriefingSchema,
} from '../dist/shared/proactive.js'
import {
  emitLifeSignal,
  evaluateAttentionGate,
  processSignal,
  purgeMemoryDerivedData,
  registerProactiveModule,
} from '../dist/backend/modules/proactive/index.js'
import { createPreparedAction } from '../dist/backend/modules/proactive/autonomy.js'

const databaseUrl = process.env.DATABASE_URL || process.env.MIGRATION_DATABASE_URL

function mergeCookies(existing, setCookieHeader) {
  const jar = new Map(
    existing
      ? existing.split(/;\s*/).map((pair) => {
          const idx = pair.indexOf('=')
          return [pair.slice(0, idx), pair.slice(idx + 1)]
        })
      : [],
  )
  const headers = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : []
  for (const raw of headers) {
    const [kv, ...attrs] = raw.split(/;\s*/)
    const idx = kv.indexOf('=')
    const name = kv.slice(0, idx)
    const value = kv.slice(idx + 1)
    if (attrs.some((attr) => attr.toLowerCase() === 'max-age=0') || !value) jar.delete(name)
    else jar.set(name, value)
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

function parseSseFrames(raw) {
  const frames = []
  for (const block of raw.split('\n\n')) {
    const trimmed = block.trim()
    if (!trimmed || trimmed.startsWith(':')) continue
    let id = null
    let event = 'message'
    const dataLines = []
    for (const line of trimmed.split('\n')) {
      if (line.startsWith('id:')) id = line.slice(3).trim()
      else if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
    }
    if (dataLines.length > 0) {
      let data = dataLines.join('\n')
      try {
        data = JSON.parse(data)
      } catch {
        // Keep raw payload when not JSON.
      }
      frames.push({ id, event, data })
    }
  }
  return frames
}

async function openSseStream(url, headers = {}) {
  const controller = new AbortController()
  const response = await fetch(url, {
    headers: { Accept: 'text/event-stream', ...headers },
    signal: controller.signal,
  })
  assert.equal(response.status, 200, `Expected SSE 200 from ${url}, got ${response.status}`)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const events = []

  const pump = (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const parts = buffer.split('\n\n')
        buffer = parts.pop() ?? ''
        for (const part of parts) {
          events.push(...parseSseFrames(part + '\n\n'))
        }
      }
    } catch {
      // Aborted intentionally during cleanup.
    }
  })()

  return {
    events,
    async waitFor(predicate, timeoutMs = 4000) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const match = events.find(predicate)
        if (match) return match
        await delay(30)
      }
      throw new Error(`Timed out waiting for SSE event. Received: ${JSON.stringify(events)}`)
    },
    async close() {
      controller.abort()
      await reader.cancel().catch(() => {})
      await pump.catch(() => {})
    },
  }
}

async function cleanupOwners(pool, ownerIds) {
  if (!ownerIds.length) return
  const uuids = ownerIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id))
  await pool.query('DELETE FROM proactive_attention_log WHERE owner_id = ANY($1::text[])', [
    ownerIds,
  ])
  await pool.query('DELETE FROM proactive_action_ledger WHERE owner_id = ANY($1::text[])', [
    ownerIds,
  ])
  await pool.query('DELETE FROM proactive_briefings WHERE owner_id = ANY($1::text[])', [ownerIds])
  await pool.query('DELETE FROM autonomy_policies WHERE owner_id = ANY($1::text[])', [ownerIds])
  await pool.query('DELETE FROM life_signals WHERE owner_id = ANY($1::text[])', [ownerIds])
  if (uuids.length) {
    await pool.query('DELETE FROM appointment_cases WHERE recipient = ANY($1::uuid[])', [uuids])
    await pool.query('DELETE FROM shopping_conversations WHERE recipient = ANY($1::uuid[])', [
      uuids,
    ])
    await pool.query('DELETE FROM workshop_watches WHERE recipient = ANY($1::uuid[])', [uuids])
    await pool.query('DELETE FROM wallet_demo_transactions WHERE recipient = ANY($1::uuid[])', [
      uuids,
    ])
    await pool.query('DELETE FROM wallet_demo_sessions WHERE recipient = ANY($1::uuid[])', [uuids])
  }
}

async function createIsolatedProactiveApp(pool) {
  const app = Fastify({ logger: false })
  registerProactiveModule(app, {
    pool,
    boss: null,
    workerEnabled: false,
    resolveOwnerId: (request) => String(request.headers['x-test-owner']),
  })
  await app.ready()
  return app
}

test(
  'Cross-domain Ripple Engine: shortfall, repayment unlock, rain L2 buffer, and AI Memory purge',
  { skip: !databaseUrl },
  async (t) => {
    await runMigrations({ connectionString: databaseUrl, logger() {} })
    const pool = new pg.Pool({ connectionString: databaseUrl })
    const ownerId = randomUUID()
    const app = await createIsolatedProactiveApp(pool)
    t.after(async () => {
      await app.close()
      await cleanupOwners(pool, [ownerId])
      await pool.end()
    })

    // 1A. Wallet x Cart shortfall creates VND counter-proposal.
    const shortfallSignal = await emitLifeSignal(pool, {
      ownerId,
      domain: 'shopping',
      signalType: 'shopping.cart_updated',
      severity: 'attention',
      dedupeKey: `shortfall:${ownerId}`,
      payload: {
        balanceVnd: 500_000,
        upcomingBillsVnd: 200_000,
        activeCartVnd: 350_000,
        interestedWorkshopsVnd: 180_000,
      },
    })
    const afterShortfall = await processSignal(pool, shortfallSignal.signal.id, ownerId)
    assert.equal(afterShortfall.processed, true)
    const parsedBriefing = ProactiveBriefingSchema.parse(afterShortfall.briefing)
    const shortfallCard = parsedBriefing.items.find(
      (item) => item.actionClass === 'wallet_shortfall_plan',
    )
    assert.ok(shortfallCard, 'Expected shortfall counter-proposal card')
    assert.match(shortfallCard.title, /230\.000/)
    assert.ok(Array.isArray(shortfallCard.forwardPayload.options))
    assert.ok(shortfallCard.forwardPayload.options.length >= 2)

    // 1B. Repayment clear unlocks previously blocked plan.
    const repaySignal = await emitLifeSignal(pool, {
      ownerId,
      domain: 'finance',
      signalType: 'repayment.cleared',
      severity: 'calm',
      dedupeKey: `repay:${ownerId}`,
      payload: {
        clearedAmountVnd: 400_000,
        balanceVnd: 900_000,
        upcomingBillsVnd: 200_000,
        activeCartVnd: 350_000,
        interestedWorkshopsVnd: 180_000,
      },
    })
    const afterRepay = await processSignal(pool, repaySignal.signal.id, ownerId)
    const unlockCard = afterRepay.briefing.items.find(
      (item) => item.actionClass === 'repayment_unlock',
    )
    assert.ok(unlockCard, 'Expected repayment unlock card after shortfall clears')
    assert.equal(unlockCard.targetRoute, '/mua-sam')

    // 1C. Calendar rain triggers L2 +15m departure buffer when policy is auto_with_undo.
    const caseId = randomUUID()
    const reminderAt = new Date(Date.now() + 2 * 3600_000).toISOString()
    await pool.query(
      `INSERT INTO appointment_cases (id, recipient, source, event_ref, event, plan, reminder_at)
       VALUES ($1::uuid, $2::uuid, 'sample', $3, $4::jsonb, $5::jsonb, $6::timestamptz)`,
      [
        caseId,
        ownerId,
        `rain-test:${caseId}`,
        JSON.stringify({
          title: 'Họp đối tác Quận 1',
          startAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
          endAt: new Date(Date.now() + 4 * 3600_000).toISOString(),
          status: 'confirmed',
        }),
        JSON.stringify({ departureBufferMinutes: 10 }),
        reminderAt,
      ],
    )
    const patchPolicy = await app.inject({
      method: 'PATCH',
      url: '/api/autonomy',
      headers: { 'x-test-owner': ownerId },
      payload: { actionClass: 'appointment_rain_buffer', mode: 'auto_with_undo' },
    })
    assert.equal(patchPolicy.statusCode, 200, patchPolicy.body)

    const rainSignal = await emitLifeSignal(pool, {
      ownerId,
      domain: 'personal',
      signalType: 'calendar.rain_risk',
      entityId: caseId,
      severity: 'attention',
      dedupeKey: `rain:${caseId}`,
      payload: {
        caseId,
        eventTitle: 'Họp đối tác Quận 1',
        rainLikely: true,
        bufferMinutes: 15,
      },
    })
    const afterRain = await processSignal(pool, rainSignal.signal.id, ownerId)
    const bufferAction = afterRain.briefing.autoActed.find(
      (item) => item.actionClass === 'appointment_rain_buffer',
    )
    assert.ok(bufferAction, 'Expected L2 rain buffer auto-act')
    assert.equal(bufferAction.tier, 'L2')
    assert.equal(bufferAction.canUndo, true)

    const {
      rows: [updatedCase],
    } = await pool.query(
      'SELECT plan, reminder_at FROM appointment_cases WHERE id = $1::uuid AND recipient = $2::uuid',
      [caseId, ownerId],
    )
    assert.equal(updatedCase.plan.departureBufferMinutes, 25)
    assert.equal(
      new Date(updatedCase.reminder_at).getTime(),
      new Date(reminderAt).getTime() - 15 * 60_000,
    )

    // Undo restores exact prior departure buffer and reminder time.
    const undoRes = await app.inject({
      method: 'POST',
      url: `/api/actions/${bufferAction.id}/undo`,
      headers: { 'x-test-owner': ownerId },
    })
    assert.equal(undoRes.statusCode, 200, undoRes.body)
    assert.equal(undoRes.json().action.status, 'undone')
    const {
      rows: [restoredCase],
    } = await pool.query(
      'SELECT plan, reminder_at FROM appointment_cases WHERE id = $1::uuid AND recipient = $2::uuid',
      [caseId, ownerId],
    )
    assert.equal(restoredCase.plan.departureBufferMinutes, 10)
    assert.equal(new Date(restoredCase.reminder_at).getTime(), new Date(reminderAt).getTime())

    // 1D. AI Memory cascade & clean wipe when turned off.
    const memSignal = await emitLifeSignal(pool, {
      ownerId,
      domain: 'memory',
      signalType: 'memory.preference_updated',
      severity: 'calm',
      dedupeKey: `mem:${ownerId}`,
      payload: {
        preferenceValue: 'thích làm bánh brownie ít ngọt',
        matchedWorkshopName: 'Workshop Brownie Ít Ngọt',
        matchedWorkshopPriceVnd: 220_000,
      },
    })
    const afterMem = await processSignal(pool, memSignal.signal.id, ownerId)
    assert.ok(afterMem.briefing.items.some((item) => item.actionClass === 'memory_derived_match'))

    const purged = await purgeMemoryDerivedData(pool, ownerId)
    assert.ok(purged.deletedSignals >= 1)
    assert.ok(purged.deletedActions >= 1)
    assert.equal(
      purged.briefing.items.some((item) => item.actionClass === 'memory_derived_match'),
      false,
    )
    const { rows: remainingMem } = await pool.query(
      `SELECT count(*)::int AS total FROM life_signals WHERE owner_id = $1 AND domain = 'memory'`,
      [ownerId],
    )
    assert.equal(remainingMem[0].total, 0)
  },
)

test(
  '4-Tier Autonomy, L3 hard-lock, Earned Autonomy promotion (3x) and auto-demotion (2x)',
  { skip: !databaseUrl },
  async (t) => {
    await runMigrations({ connectionString: databaseUrl, logger() {} })
    const pool = new pg.Pool({ connectionString: databaseUrl })
    const ownerId = randomUUID()
    const app = await createIsolatedProactiveApp(pool)
    t.after(async () => {
      await app.close()
      await cleanupOwners(pool, [ownerId])
      await pool.end()
    })

    // L3 hard-locked actions cannot be promoted to auto_with_undo or approved via batch.
    for (const actionClass of L3_HARD_LOCKED_ACTIONS) {
      const promoteRes = await app.inject({
        method: 'PATCH',
        url: '/api/autonomy',
        headers: { 'x-test-owner': ownerId },
        payload: { actionClass, mode: 'auto_with_undo' },
      })
      assert.equal(promoteRes.statusCode, 400, `${actionClass} must reject auto_with_undo`)

      const lockedAction = await createPreparedAction(pool, {
        ownerId,
        actionClass,
        title: `L3 test ${actionClass}`,
        summary: 'Must stay hard-locked',
      })
      assert.equal(lockedAction.tier, 'L3')
      const batchRes = await app.inject({
        method: 'POST',
        url: '/api/actions/batch',
        headers: { 'x-test-owner': ownerId },
        payload: { ids: [lockedAction.id] },
      })
      assert.equal(batchRes.statusCode, 400, `${actionClass} must be rejected by batch approve`)
    }

    // Earned Autonomy: 3 consecutive unedited L1 approvals set promotion_offered_at.
    let promotedOnThird = false
    for (let i = 1; i <= 3; i++) {
      const prepared = await createPreparedAction(pool, {
        ownerId,
        actionClass: 'shopping_branch_swap',
        tier: 'L1',
        title: `Đổi chi nhánh #${i}`,
        summary: 'Cập nhật tồn kho còn hàng.',
      })
      const res = await app.inject({
        method: 'POST',
        url: `/api/actions/${prepared.id}/approve`,
        headers: { 'x-test-owner': ownerId },
        payload: { edited: false },
      })
      assert.equal(res.statusCode, 200, res.body)
      if (i === 3) promotedOnThird = res.json().promotionOffered
    }
    assert.equal(promotedOnThird, true)

    const listAfter3 = await app.inject({
      url: '/api/autonomy',
      headers: { 'x-test-owner': ownerId },
    })
    assert.equal(listAfter3.statusCode, 200)
    const swapPolicy = listAfter3
      .json()
      .policies.find((p) => p.actionClass === 'shopping_branch_swap')
    assert.ok(swapPolicy.promotionOfferedAt, 'Expected promotionOfferedAt after 3 clean approvals')
    assert.equal(swapPolicy.consecutiveApproved, 3)

    // Accept promotion -> mode becomes auto_with_undo.
    const acceptRes = await app.inject({
      method: 'PATCH',
      url: '/api/autonomy',
      headers: { 'x-test-owner': ownerId },
      payload: { actionClass: 'shopping_branch_swap', acceptPromotion: true },
    })
    assert.equal(acceptRes.statusCode, 200, acceptRes.body)
    assert.equal(acceptRes.json().mode, 'auto_with_undo')

    // 2 undos/dismissals on L2 auto-demote back to prepare (L1).
    const l2First = await app.inject({
      method: 'POST',
      url: '/api/actions/batch',
      headers: { 'x-test-owner': ownerId },
      payload: {
        ids: [
          (
            await createPreparedAction(pool, {
              ownerId,
              actionClass: 'shopping_branch_swap',
              tier: 'L2',
              title: 'L2 swap 1',
              summary: 'Test demotion 1',
            })
          ).id,
          (
            await createPreparedAction(pool, {
              ownerId,
              actionClass: 'shopping_branch_swap',
              tier: 'L2',
              title: 'L2 swap 2',
              summary: 'Test demotion 2',
            })
          ).id,
        ],
      },
    })
    assert.equal(l2First.statusCode, 200, l2First.body)
    const [firstApplied, secondApplied] = l2First.json().approved

    const undo1 = await app.inject({
      method: 'POST',
      url: `/api/actions/${firstApplied.id}/undo`,
      headers: { 'x-test-owner': ownerId },
    })
    assert.equal(undo1.statusCode, 200)
    assert.equal(undo1.json().demoted, false)

    const dismiss2 = await app.inject({
      method: 'POST',
      url: `/api/actions/${secondApplied.id}/dismiss`,
      headers: { 'x-test-owner': ownerId },
      payload: { reason: 'Không đúng chi nhánh mong muốn' },
    })
    assert.equal(dismiss2.statusCode, 200)
    assert.equal(dismiss2.json().demoted, true)

    const finalAutonomy = await app.inject({
      url: '/api/autonomy',
      headers: { 'x-test-owner': ownerId },
    })
    assert.equal(
      finalAutonomy.json().policies.find((p) => p.actionClass === 'shopping_branch_swap').mode,
      'prepare',
    )
  },
)

test(
  'Attention Gate: quiet hours, active meeting deferral, urgent override, and 3-dismiss cooldown',
  { skip: !databaseUrl },
  async (t) => {
    await runMigrations({ connectionString: databaseUrl, logger() {} })
    const pool = new pg.Pool({ connectionString: databaseUrl })
    const ownerId = randomUUID()
    const app = await createIsolatedProactiveApp(pool)
    t.after(async () => {
      await app.close()
      await cleanupOwners(pool, [ownerId])
      await pool.end()
    })

    // 23:00 Asia/Ho_Chi_Minh = 16:00Z -> quiet hours active (22:00-07:00).
    const quietNow = new Date('2026-12-29T16:00:00Z')
    const quietResult = await evaluateAttentionGate(pool, ownerId, {
      signalType: 'shopping.restock',
      domain: 'shopping',
      severity: 'attention',
      title: 'Hàng mới về',
      now: quietNow,
    })
    assert.equal(quietResult.allowed, false)
    assert.equal(quietResult.decision, 'deferred_quiet_hours')

    // Urgent safety override breaks through quiet hours.
    const urgentResult = await evaluateAttentionGate(pool, ownerId, {
      signalType: 'appointment.departure_overdue',
      domain: 'personal',
      severity: 'urgent',
      urgentBreakthrough: true,
      title: 'Sắp trễ giờ họp',
      now: quietNow,
    })
    assert.equal(urgentResult.allowed, true)
    assert.equal(urgentResult.decision, 'notified')

    // 14:00 Asia/Ho_Chi_Minh = 07:00Z -> outside quiet hours, active meeting defers non-urgent alerts.
    const daytimeNow = new Date('2026-12-29T07:00:00Z')
    await pool.query(
      `INSERT INTO appointment_cases (id, recipient, source, event_ref, event)
       VALUES ($1::uuid, $2::uuid, 'sample', $3, $4::jsonb)`,
      [
        randomUUID(),
        ownerId,
        `meeting-test:${ownerId}`,
        JSON.stringify({
          title: 'Họp tổng kết',
          startAt: '2026-12-29T06:30:00Z',
          endAt: '2026-12-29T07:30:00Z',
          status: 'confirmed',
        }),
      ],
    )
    const meetingResult = await evaluateAttentionGate(pool, ownerId, {
      signalType: 'workshop.digest',
      domain: 'workshop',
      severity: 'calm',
      title: 'Gợi ý workshop tuần này',
      now: daytimeNow,
    })
    assert.equal(meetingResult.allowed, false)
    assert.equal(meetingResult.decision, 'deferred_meeting')

    // Clear meeting window and trigger 3 dismissals in 14d -> cooldown_briefing_only.
    await pool.query('DELETE FROM appointment_cases WHERE recipient = $1::uuid', [ownerId])
    for (let i = 0; i < 3; i++) {
      const action = await createPreparedAction(pool, {
        ownerId,
        actionClass: 'repayment_reminder',
        title: `Dismiss ${i}`,
        summary: 'Test cooldown',
        forwardPayload: { signalType: 'repayment.noisy' },
      })
      const dis = await app.inject({
        method: 'POST',
        url: `/api/actions/${action.id}/dismiss`,
        headers: { 'x-test-owner': ownerId },
      })
      assert.equal(dis.statusCode, 200)
    }
    const cooldownResult = await evaluateAttentionGate(pool, ownerId, {
      signalType: 'repayment.noisy',
      domain: 'finance',
      severity: 'attention',
      actionClass: 'repayment_reminder',
      title: 'Nhắc đối soát lặp lại',
      now: daytimeNow,
    })
    assert.equal(cooldownResult.allowed, false)
    assert.equal(cooldownResult.decision, 'cooldown_briefing_only')

    const silentLog = await app.inject({
      url: '/api/proactive/silent-log',
      headers: { 'x-test-owner': ownerId },
    })
    assert.equal(silentLog.statusCode, 200, silentLog.body)
    const decisions = new Set(silentLog.json().entries.map((entry) => entry.decision))
    assert.ok(decisions.has('deferred_quiet_hours'))
    assert.ok(decisions.has('deferred_meeting'))
    assert.ok(decisions.has('notified'))
    assert.ok(decisions.has('cooldown_briefing_only'))
  },
)

test(
  'Real-time SSE GET /api/events: live pg_notify, strict owner isolation, and Last-Event-ID replay',
  { skip: !databaseUrl },
  async (t) => {
    await runMigrations({ connectionString: databaseUrl, logger() {} })
    const pool = new pg.Pool({ connectionString: databaseUrl })
    const ownerA = randomUUID()
    const ownerB = randomUUID()
    const app = await createIsolatedProactiveApp(pool)
    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' })

    t.after(async () => {
      await app.close()
      await cleanupOwners(pool, [ownerA, ownerB])
      await pool.end()
    })

    const streamA = await openSseStream(`${baseUrl}/api/events`, { 'x-test-owner': ownerA })
    const streamB = await openSseStream(`${baseUrl}/api/events`, { 'x-test-owner': ownerB })
    t.after(async () => {
      await streamA.close()
      await streamB.close()
    })

    await streamA.waitFor((e) => e.event === 'connected')
    await streamB.waitFor((e) => e.event === 'connected')

    const firstSignalA = await emitLifeSignal(pool, {
      ownerId: ownerA,
      domain: 'finance',
      signalType: 'wallet.updated',
      severity: 'attention',
      dedupeKey: `sse:a1:${ownerA}`,
      payload: { note: 'owner-a-first' },
    })
    const deliveredA = await streamA.waitFor((e) => e.id === firstSignalA.signal.id)
    assert.equal(deliveredA.data.ownerId, ownerA)

    await delay(150)
    assert.equal(
      streamB.events.some((e) => e.id === firstSignalA.signal.id),
      false,
      'Owner B must NEVER receive Owner A SSE events',
    )

    // Disconnect A, emit second signal, reconnect with Last-Event-ID -> replayed cleanly.
    await streamA.close()
    const secondSignalA = await emitLifeSignal(pool, {
      ownerId: ownerA,
      domain: 'shopping',
      signalType: 'shopping.cart_updated',
      severity: 'calm',
      dedupeKey: `sse:a2:${ownerA}`,
      payload: { note: 'owner-a-missed' },
    })

    const replayStream = await openSseStream(`${baseUrl}/api/events`, {
      'x-test-owner': ownerA,
      'Last-Event-ID': firstSignalA.signal.id,
    })
    t.after(() => replayStream.close())
    const replayed = await replayStream.waitFor((e) => e.id === secondSignalA.signal.id)
    assert.equal(replayed.data.ownerId, ownerA)
    assert.equal(replayed.data.payload.replayed, true)
  },
)

test(
  'Demo Mode isolation: 404 when PAPA_DEMO_MODE=0; login, 4 scenarios, and reset when PAPA_DEMO_MODE=1',
  { skip: !databaseUrl },
  async (t) => {
    await runMigrations({ connectionString: databaseUrl, logger() {} })
    const envKeys = ['DATABASE_URL', 'PAPA_DEMO_MODE', 'PAPA_WORKER', 'PAPA_AI', 'NODE_ENV', 'HOST']
    const prevEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
    t.after(() => {
      for (const [key, value] of Object.entries(prevEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    })

    // Disabled deployment returns 404 on every /api/demo/* route.
    Object.assign(process.env, {
      DATABASE_URL: databaseUrl,
      PAPA_DEMO_MODE: '0',
      PAPA_WORKER: '0',
      PAPA_AI: '0',
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
    })
    const disabledApp = buildApp({ auth: { enabled: false } })
    await disabledApp.ready()
    t.after(() => disabledApp.close())
    assert.equal((await disabledApp.inject('/api/demo/status')).statusCode, 404)
    assert.equal(
      (await disabledApp.inject({ method: 'POST', url: '/api/demo/login' })).statusCode,
      404,
    )
    assert.equal(
      (await disabledApp.inject({ method: 'POST', url: '/api/demo/reset' })).statusCode,
      404,
    )
    assert.equal(
      (await disabledApp.inject({ method: 'POST', url: '/api/demo/scenarios/proactive-triage' }))
        .statusCode,
      404,
    )

    // Enabled Demo Mode supports 1-click login, all 4 scenarios, and clean reset.
    process.env.PAPA_DEMO_MODE = '1'
    const demoApp = buildApp({ auth: { enabled: true, origin: 'http://127.0.0.1:3000' } })
    await demoApp.ready()
    t.after(() => demoApp.close())

    const statusRes = await demoApp.inject('/api/demo/status')
    assert.equal(statusRes.statusCode, 200, statusRes.body)
    assert.equal(statusRes.json().enabled, true)

    const loginRes = await demoApp.inject({
      method: 'POST',
      url: '/api/demo/login',
      headers: { origin: 'http://127.0.0.1:3000' },
    })
    assert.equal(loginRes.statusCode, 200, loginRes.body)
    const cookie = mergeCookies('', loginRes.headers['set-cookie'])
    assert.ok(cookie.includes('papa-session='), 'Expected demo session cookie')
    assert.equal(loginRes.json().account.email, 'demo@papa.local')

    for (const scenarioId of DEMO_SCENARIO_IDS) {
      const res = await demoApp.inject({
        method: 'POST',
        url: `/api/demo/scenarios/${scenarioId}`,
        headers: { cookie, origin: 'http://127.0.0.1:3000' },
      })
      assert.equal(res.statusCode, 200, `Scenario ${scenarioId} failed: ${res.body}`)
    }

    const briefingAfterScenarios = await demoApp.inject({
      url: '/api/briefing/current',
      headers: { cookie },
    })
    assert.equal(briefingAfterScenarios.statusCode, 200, briefingAfterScenarios.body)
    ProactiveBriefingSchema.parse(briefingAfterScenarios.json())

    const resetRes = await demoApp.inject({
      method: 'POST',
      url: '/api/demo/reset',
      headers: { cookie, origin: 'http://127.0.0.1:3000' },
    })
    assert.equal(resetRes.statusCode, 200, resetRes.body)

    const briefingAfterReset = await demoApp.inject({
      url: '/api/briefing/current',
      headers: { cookie },
    })
    assert.equal(briefingAfterReset.statusCode, 200)
    assert.equal(briefingAfterReset.json().pulse.pendingDecisions, 0)
  },
)
