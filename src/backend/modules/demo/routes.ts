import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import {
  DemoScenarioIdSchema,
  type DemoScenarioId,
  type ProactiveBriefing,
} from '../../../shared/proactive.ts'
import { accountPolicyVersion } from '../../platform/auth/privacy.ts'
import { transaction } from '../../platform/transaction.mjs'
import {
  createPreparedAction,
  emitLifeSignal,
  evaluateAttentionGate,
  getVietnamDateString,
  isUuid,
  notifyOwnerEvent,
  recordAttentionDecision,
  runCalendarCommuteRainCascade,
  runExpenseBudgetRipple,
  runMemoryCascade,
  runStudyDeadlineRipple,
  synthesizeBriefing,
} from '../proactive/index.ts'

export const DEMO_ACCOUNT_EMAIL = 'demo@papa.local'
export const DEMO_ACCOUNT_USERNAME = 'demo'
export const DEMO_ACCOUNT_DISPLAY_NAME = 'Minh An'

export type DemoScenarioMeta = {
  id: DemoScenarioId
  titleEn: string
  titleVi: string
  summaryEn: string
  summaryVi: string
  targetRoute: string
}

export const DEMO_SCENARIOS: readonly DemoScenarioMeta[] = [
  {
    id: 'study-calendar-triage',
    titleEn: 'Study .ics × Calendar Free-Slot Triage',
    titleVi: 'Deadline môn học .ics × Lịch trống',
    summaryEn:
      'Seeds realistic UIT Moodle .ics deadlines, computes free calendar blocks, and creates batch-ready L1 triage actions.',
    summaryVi:
      'Tạo deadline .ics mẫu kiểu Courses UIT, đối chiếu lịch trống cá nhân và lên đề xuất duyệt nhanh 1 chạm.',
    targetRoute: '/hoc-tap',
  },
  {
    id: 'expense-budget-guard',
    titleEn: 'Personal Budget 88% & Recurring Bill Guard',
    titleVi: 'Cảnh báo ngân sách 88% & Hóa đơn định kỳ',
    summaryEn:
      'Seeds real-schema expense entries crossing 80% of monthly cap plus a recurring bill due in 2 days.',
    summaryVi:
      'Tạo giao dịch chi tiêu vượt ngưỡng 80% hạn mức tháng và hóa đơn định kỳ sắp đến hạn trong 48 giờ.',
    targetRoute: '/chi-tieu',
  },
  {
    id: 'mcp-hitl-safety',
    titleEn: 'Quiet Hours, L2 Undo & L3 Hard-Locked HITL',
    titleVi: 'Giờ yên lặng, L2 Hoàn tác & Khóa cứng L3',
    summaryEn:
      'Defers non-urgent noise during an active meeting, applies an L2 rain departure buffer, and locks Calendar/MCP send calls behind L3.',
    summaryVi:
      'Hoãn nhiễu khi đang họp, tự cộng đệm đi mưa (L2 Hoàn tác) và khóa gửi tin MCP / ghi Calendar ở mức L3.',
    targetRoute: '/ket-noi',
  },
  {
    id: 'adaptive-watcher-memory',
    titleEn: 'Custom Watcher, Memory Cascade & Promotion',
    titleVi: 'Watcher tùy chỉnh, Bộ nhớ & Thăng hạng L1→L2',
    summaryEn:
      'Seeds a user-defined proactive watcher, learned preference signal, L1→L2 promotion chip, and clean AI Memory purge.',
    summaryVi:
      'Tạo Proactive Watcher tùy chỉnh, tín hiệu bộ nhớ học được, đề xuất lên L2 và xóa sạch khi tắt AI Memory.',
    targetRoute: '/hoat-dong-nen',
  },
] as const

export type RegisterDemoOptions = {
  pool?: Pool | null
  enabled: boolean
  resolveOwnerId?: (request: FastifyRequest, reply: FastifyReply) => string
  createSessionForAccount?: (
    accountId: string,
    reply: FastifyReply,
    request: FastifyRequest,
  ) => Promise<void> | void
}

type DemoAccountRecord = {
  id: string
  username: string
  email: string
  displayName: string
  aiMemoryEnabled: boolean
}

async function ensureDemoAccount(pool: Pool): Promise<DemoAccountRecord> {
  return transaction(pool, async (client: PoolClient) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('papa:demo-account', 0))")
    const existing = await client.query<{
      id: string
      username: string
      email: string | null
      ai_memory_enabled: boolean
    }>(
      `SELECT id, username, email, ai_memory_enabled
       FROM app_accounts WHERE email = $1 LIMIT 1 FOR UPDATE`,
      [DEMO_ACCOUNT_EMAIL],
    )

    let account = existing.rows[0]
    if (!account) {
      const usernameTaken = await client.query<{ id: string }>(
        'SELECT id FROM app_accounts WHERE username = $1 LIMIT 1',
        [DEMO_ACCOUNT_USERNAME],
      )
      const insertUsername = usernameTaken.rowCount ? 'papa_demo_sandbox' : DEMO_ACCOUNT_USERNAME
      const inserted = await client.query<{
        id: string
        username: string
        email: string | null
        ai_memory_enabled: boolean
      }>(
        `INSERT INTO app_accounts (username, email, ai_memory_enabled)
         VALUES ($1, $2, true)
         RETURNING id, username, email, ai_memory_enabled`,
        [insertUsername, DEMO_ACCOUNT_EMAIL],
      )
      account = inserted.rows[0]
    }

    for (const purpose of ['terms', 'privacy', 'ai-memory'] as const) {
      const { rowCount } = await client.query(
        `SELECT 1 FROM app_account_policy_events
         WHERE account_id = $1 AND purpose = $2 AND version = $3 AND granted`,
        [account.id, purpose, accountPolicyVersion],
      )
      if (!rowCount) {
        await client.query(
          `INSERT INTO app_account_policy_events (account_id, purpose, version, granted)
           VALUES ($1, $2, $3, true)`,
          [account.id, purpose, accountPolicyVersion],
        )
      }
    }

    return {
      id: account.id,
      username: account.username,
      email: account.email ?? DEMO_ACCOUNT_EMAIL,
      displayName: DEMO_ACCOUNT_DISPLAY_NAME,
      aiMemoryEnabled: account.ai_memory_enabled,
    }
  })
}

async function resolveIsolatedDemoOwner(
  pool: Pool,
  options: RegisterDemoOptions,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<
  | { ok: true; ownerId: string; account: DemoAccountRecord }
  | { ok: false; status: number; code: string }
> {
  const demoAccount = await ensureDemoAccount(pool)
  if (!options.resolveOwnerId) return { ok: true, ownerId: demoAccount.id, account: demoAccount }

  let callerId: string
  try {
    callerId = options.resolveOwnerId(request, reply)
  } catch {
    return { ok: false, status: 401, code: 'demo-login-required' }
  }
  if (callerId === demoAccount.id) {
    return { ok: true, ownerId: demoAccount.id, account: demoAccount }
  }
  if (isUuid(callerId)) {
    const {
      rows: [otherAccount],
    } = await pool.query<{ email: string | null }>(
      'SELECT email FROM app_accounts WHERE id = $1::uuid',
      [callerId],
    )
    if (otherAccount && otherAccount.email !== DEMO_ACCOUNT_EMAIL) {
      return { ok: false, status: 403, code: 'demo-account-only' }
    }
  }
  return { ok: true, ownerId: callerId, account: demoAccount }
}

async function wipeSandboxOwnerData(client: PoolClient, ownerId: string) {
  for (const table of [
    'proactive_attention_log',
    'proactive_briefings',
    'proactive_action_ledger',
    'autonomy_policies',
    'life_signals',
    'proactive_watchers',
    'study_deadlines',
    'study_ics_feeds',
    'expense_entries',
    'recurring_bills',
    'monthly_budgets',
  ]) {
    await client.query(`DELETE FROM ${table} WHERE owner_id = $1`, [ownerId])
  }

  if (isUuid(ownerId)) {
    const {
      rows: [appt],
    } = await client.query<{ ok: boolean }>(
      "SELECT to_regclass('public.appointment_cases') IS NOT NULL AS ok",
    )
    if (appt?.ok) {
      await client.query('DELETE FROM appointment_cases WHERE recipient = $1::uuid', [ownerId])
    }
    const {
      rows: [mem],
    } = await client.query<{ ok: boolean }>(
      "SELECT to_regclass('public.agent_conversational_memories') IS NOT NULL AS ok",
    )
    if (mem?.ok) {
      await client.query('DELETE FROM agent_conversational_memories WHERE owner_id = $1::uuid', [
        ownerId,
      ])
    }
    await client.query(
      'UPDATE app_accounts SET ai_memory_enabled = true WHERE id = $1::uuid AND email = $2',
      [ownerId, DEMO_ACCOUNT_EMAIL],
    )
  }
}

function addDaysVn(days: number): string {
  const base = new Date(`${getVietnamDateString(new Date())}T00:00:00Z`)
  base.setUTCDate(base.getUTCDate() + days)
  return base.toISOString().slice(0, 10)
}

async function seedStudyCalendarTriage(client: PoolClient, ownerId: string) {
  const feedId = randomUUID()
  const due1 = new Date(Date.now() + 18 * 3_600_000).toISOString()
  const due2 = new Date(Date.now() + 42 * 3_600_000).toISOString()
  await client.query(
    `INSERT INTO study_ics_feeds (id, owner_id, label, source_kind, event_count, last_synced_at)
     VALUES ($1::uuid, $2, 'Courses UIT (Demo .ics)', 'uploaded_ics', 2, now())`,
    [feedId, ownerId],
  )
  await client.query(
    `INSERT INTO study_deadlines (id, owner_id, feed_id, external_uid, course_name, title, due_at, status, source_label)
     VALUES
       ($1::uuid, $3, $4::uuid, 'demo-uit-cs329', 'CS329', 'Lab 3: Agentic Tool Evaluation', $5::timestamptz, 'upcoming', 'Mô phỏng'),
       ($2::uuid, $3, $4::uuid, 'demo-uit-se373', 'SE373', 'Quiz Chương 4: Autonomy & Safety', $6::timestamptz, 'upcoming', 'Mô phỏng')`,
    [randomUUID(), randomUUID(), ownerId, feedId, due1, due2],
  )
  const { signal } = await emitLifeSignal(
    client,
    {
      ownerId,
      domain: 'study',
      signalType: 'study.deadline_upcoming',
      severity: 'attention',
      dedupeKey: `demo:study:${Date.now()}`,
      payload: {
        courseName: 'CS329',
        title: 'Lab 3: Agentic Tool Evaluation',
        dueAt: due1,
        hoursLeft: 18,
        sourceLabel: 'Mô phỏng',
      },
    },
    { skipEnqueue: true },
  )
  await runStudyDeadlineRipple(client, ownerId, signal)
  await recordAttentionDecision(client, ownerId, {
    signalType: 'study.feed_poll_unchanged',
    domain: 'study',
    decision: 'silent',
    title: 'Kiểm tra lịch học Courses UIT định kỳ',
    reason: 'Chưa có bài tập mới ngoài 2 deadline đang theo dõi; giữ yên lặng.',
    skipNotify: true,
  })
}

async function seedExpenseBudgetGuard(client: PoolClient, ownerId: string) {
  const monthKey = getVietnamDateString(new Date()).slice(0, 7)
  await client.query(
    `INSERT INTO monthly_budgets (owner_id, month_key, category, limit_vnd)
     VALUES ($1, $2, '__total__', 5000000)
     ON CONFLICT (owner_id, month_key, category) DO UPDATE SET limit_vnd = 5000000`,
    [ownerId, monthKey],
  )
  await client.query(
    `INSERT INTO expense_entries (owner_id, amount_vnd, kind, category, note, source)
     VALUES
       ($1, 2600000, 'expense', 'housing', 'Tiền trọ tháng này', 'demo'),
       ($1, 1350000, 'expense', 'food', 'Ăn uống & cà phê', 'demo'),
       ($1, 450000, 'expense', 'transport', 'Xăng xe & gửi xe', 'demo'),
       ($1, 6500000, 'income', 'allowance', 'Trợ cấp & freelance', 'demo')`,
    [ownerId],
  )
  const billDue = addDaysVn(2)
  await client.query(
    `INSERT INTO recurring_bills (owner_id, label, amount_vnd, category, due_day, next_due_date)
     VALUES ($1, 'Internet & Điện phòng trọ', 480000, 'bills', 28, $2::date)`,
    [ownerId, billDue],
  )
  const { signal: s1 } = await emitLifeSignal(
    client,
    {
      ownerId,
      domain: 'finance',
      signalType: 'expense.budget_threshold',
      severity: 'attention',
      dedupeKey: `demo:budget:${Date.now()}`,
      payload: { monthKey, expenseVnd: 4_400_000, budgetLimitVnd: 5_000_000, utilizationPct: 88 },
    },
    { skipEnqueue: true },
  )
  await runExpenseBudgetRipple(client, ownerId, s1)
  const { signal: s2 } = await emitLifeSignal(
    client,
    {
      ownerId,
      domain: 'finance',
      signalType: 'bill.due_soon',
      severity: 'attention',
      dedupeKey: `demo:bill:${Date.now()}`,
      payload: { label: 'Internet & Điện phòng trọ', amountVnd: 480_000, dueDate: billDue },
    },
    { skipEnqueue: true },
  )
  await runExpenseBudgetRipple(client, ownerId, s2)
}

async function seedMcpHitlSafety(client: PoolClient, ownerId: string) {
  const now = Date.now()
  const meetingId = randomUUID()
  const apptId = randomUUID()
  if (isUuid(ownerId)) {
    await client.query(
      `INSERT INTO appointment_cases (id, recipient, source, event_ref, event, version, plan, remind_enabled, reminder_at)
       VALUES
         ($1::uuid, $3::uuid, 'sample', 'demo-meeting', $4::jsonb, 1, '{}'::jsonb, false, NULL),
         ($2::uuid, $3::uuid, 'sample', 'demo-rain-appt', $5::jsonb, 1, $6::jsonb, true, $7::timestamptz)
       ON CONFLICT (recipient, source, event_ref) DO UPDATE SET
         event = EXCLUDED.event, plan = EXCLUDED.plan, updated_at = now()`,
      [
        meetingId,
        apptId,
        ownerId,
        JSON.stringify({
          title: 'Họp nhóm Đồ án',
          status: 'online',
          startAt: new Date(now - 15 * 60_000).toISOString(),
          endAt: new Date(now + 45 * 60_000).toISOString(),
          location: 'Google Meet',
        }),
        JSON.stringify({
          title: 'Gặp giảng viên hướng dẫn',
          status: 'in-person',
          startAt: new Date(now + 120 * 60_000).toISOString(),
          endAt: new Date(now + 180 * 60_000).toISOString(),
          location: 'ĐH CNTT (UIT), Thủ Đức',
        }),
        JSON.stringify({ departureBufferMinutes: 10, rainProbability: 85 }),
        new Date(now + 75 * 60_000).toISOString(),
      ],
    )
  }
  await client.query(
    `INSERT INTO autonomy_policies (owner_id, action_class, mode, quiet_hours, updated_at)
     VALUES ($1, 'appointment_rain_buffer', 'auto_with_undo', $2::jsonb, now())
     ON CONFLICT (owner_id, action_class) DO UPDATE SET mode = 'auto_with_undo', updated_at = now()`,
    [
      ownerId,
      JSON.stringify({ enabled: true, start: '22:00', end: '07:00', tz: 'Asia/Ho_Chi_Minh' }),
    ],
  )
  await evaluateAttentionGate(client, ownerId, {
    signalType: 'mcp.digest_minor',
    domain: 'mcp',
    severity: 'calm',
    title: 'Thông báo thông tin không khẩn từ MCP',
    skipNotify: true,
  })
  const { signal } = await emitLifeSignal(
    client,
    {
      ownerId,
      domain: 'personal',
      signalType: 'calendar.rain_risk',
      entityId: apptId,
      severity: 'urgent',
      dedupeKey: `demo:rain:${Date.now()}`,
      payload: {
        caseId: apptId,
        eventTitle: 'Gặp giảng viên hướng dẫn',
        rainLikely: true,
        bufferMinutes: 15,
        previousBufferMinutes: 10,
        externalCalendarWriteRequired: true,
      },
    },
    { skipEnqueue: true },
  )
  await runCalendarCommuteRainCascade(client, ownerId, signal)
  await createPreparedAction(client, {
    ownerId,
    signalId: signal.id,
    actionClass: 'external_call_or_message',
    tier: 'L3',
    riskLevel: 'high',
    title: 'Gửi tin Zalo báo đến muộn (Khóa cứng L3)',
    summary:
      'Bản nháp đã sẵn sàng nhưng hành động gửi tin ra ngoài luôn khóa cứng ở L3 và chờ bạn bấm Xác nhận trực tiếp.',
    whyNow: 'Đảm bảo an toàn: PAPA không bao giờ tự gửi tin nhắn qua Zalo/Telegram.',
    sourceLabel: 'Mô phỏng',
    targetRoute: '/',
  })
}

async function seedAdaptiveWatcherMemory(client: PoolClient, ownerId: string) {
  await client.query(
    `INSERT INTO proactive_watchers (owner_id, name, description, source_kind, condition_spec, interval_minutes, tier, enabled, last_summary)
     VALUES ($1, 'Nhắc deadline dưới 48h', 'Theo dõi lịch học .ics mỗi 60 phút', 'study_ics', '{"withinHours":48}'::jsonb, 60, 'L1', true, 'Đã kiểm tra lúc khởi tạo demo.')`,
    [ownerId],
  )
  const { signal } = await emitLifeSignal(
    client,
    {
      ownerId,
      domain: 'memory',
      signalType: 'memory.preference_updated',
      severity: 'attention',
      dedupeKey: `demo:memory:${Date.now()}`,
      payload: { preferenceValue: 'Ưu tiên học buổi sáng 08:00–11:00, nhắc trước deadline 48h' },
    },
    { skipEnqueue: true },
  )
  await runMemoryCascade(client, ownerId, signal)
  await client.query(
    `INSERT INTO autonomy_policies (owner_id, action_class, mode, consecutive_approved, consecutive_reverted, promotion_offered_at, updated_at)
     VALUES ($1, 'study_block_plan', 'prepare', 3, 0, now(), now())
     ON CONFLICT (owner_id, action_class) DO UPDATE SET
       mode = 'prepare', consecutive_approved = 3, promotion_offered_at = now(), updated_at = now()`,
    [ownerId],
  )
}

export function registerDemoModule(app: FastifyInstance, options: RegisterDemoOptions) {
  if (!options.enabled) return
  const { pool } = options

  app.get('/api/demo/status', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return {
      enabled: true,
      available: Boolean(pool),
      account: {
        email: DEMO_ACCOUNT_EMAIL,
        username: DEMO_ACCOUNT_USERNAME,
        displayName: DEMO_ACCOUNT_DISPLAY_NAME,
      },
      scenarios: DEMO_SCENARIOS,
    }
  })

  app.post('/api/demo/login', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'demo-unavailable' })
    const account = await ensureDemoAccount(pool)
    if (options.createSessionForAccount) {
      await options.createSessionForAccount(account.id, reply, request)
      return { ok: true, demoMode: true, account }
    }
    const sandboxOwnerId = options.resolveOwnerId
      ? options.resolveOwnerId(request, reply)
      : account.id
    return { ok: true, demoMode: true, account: { ...account, id: sandboxOwnerId } }
  })

  app.post('/api/demo/reset', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'demo-unavailable' })
    const resolved = await resolveIsolatedDemoOwner(pool, options, request, reply)
    if (!resolved.ok) return reply.code(resolved.status).send({ code: resolved.code })

    const briefing = await transaction(pool, async (client: PoolClient) => {
      await wipeSandboxOwnerData(client, resolved.ownerId)
      const fresh = await synthesizeBriefing(client, resolved.ownerId)
      await notifyOwnerEvent(client, resolved.ownerId, 'demo', {
        ambientState: fresh.ambientState,
        summary: 'Đã đặt lại dữ liệu Demo sạch.',
        payload: { reset: true },
      })
      return fresh
    })
    return { ok: true, briefing }
  })

  app.post('/api/demo/scenarios/:scenarioId', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'demo-unavailable' })
    const params = request.params as { scenarioId?: string }
    const parsed = DemoScenarioIdSchema.safeParse(params?.scenarioId)
    if (!parsed.success) {
      return reply
        .code(404)
        .send({ code: 'unknown-scenario', error: 'Kịch bản demo không tồn tại.' })
    }
    const resolved = await resolveIsolatedDemoOwner(pool, options, request, reply)
    if (!resolved.ok) return reply.code(resolved.status).send({ code: resolved.code })

    const scenarioId = parsed.data
    const briefing: ProactiveBriefing = await transaction(pool, async (client: PoolClient) => {
      await wipeSandboxOwnerData(client, resolved.ownerId)
      if (scenarioId === 'study-calendar-triage') {
        await seedStudyCalendarTriage(client, resolved.ownerId)
      } else if (scenarioId === 'expense-budget-guard') {
        await seedExpenseBudgetGuard(client, resolved.ownerId)
      } else if (scenarioId === 'mcp-hitl-safety') {
        await seedMcpHitlSafety(client, resolved.ownerId)
      } else if (scenarioId === 'adaptive-watcher-memory') {
        await seedAdaptiveWatcherMemory(client, resolved.ownerId)
      }
      const next = await synthesizeBriefing(client, resolved.ownerId)
      await notifyOwnerEvent(client, resolved.ownerId, 'demo', {
        ambientState: next.ambientState,
        summary: `Đã nạp kịch bản Demo: ${scenarioId}`,
        payload: { scenarioId },
      })
      return next
    })
    const meta = DEMO_SCENARIOS.find((s) => s.id === scenarioId)
    return { ok: true, scenarioId, targetRoute: meta?.targetRoute ?? '/', briefing }
  })
}
