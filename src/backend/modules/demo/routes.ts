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
    'standing_goals',
    'outbound_channels',
    'os_notification_events',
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
      rows: [inbox],
    } = await client.query<{ ok: boolean }>(
      "SELECT to_regclass('public.actionable_inbox') IS NOT NULL AS ok",
    )
    if (inbox?.ok) {
      await client.query('DELETE FROM actionable_inbox WHERE recipient = $1::uuid', [ownerId])
    }
    const {
      rows: [chat],
    } = await client.query<{ ok: boolean }>(
      "SELECT to_regclass('public.agent_chat_turns') IS NOT NULL AS ok",
    )
    if (chat?.ok) {
      await client.query('DELETE FROM agent_chat_turns WHERE recipient = $1::uuid', [ownerId])
    }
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
    for (const [table, column] of [
      ['agent_conversation_summaries', 'recipient'],
      ['agent_adaptive_preferences', 'owner_id'],
      ['agent_adaptive_evidence', 'owner_id'],
      ['agent_private_skills', 'owner_id'],
      ['appointment_preferences', 'recipient'],
    ] as const) {
      const {
        rows: [present],
      } = await client.query<{ ok: boolean }>(
        `SELECT to_regclass('public.${table}') IS NOT NULL AS ok`,
      )
      if (present?.ok) {
        await client.query(`DELETE FROM ${table} WHERE ${column} = $1::uuid`, [ownerId])
      }
    }
    await client.query(
      'UPDATE app_accounts SET ai_memory_enabled = true WHERE id = $1::uuid AND email = $2',
      [ownerId, DEMO_ACCOUNT_EMAIL],
    )
  }
}

async function seedGoalForScenario(
  client: PoolClient,
  ownerId: string,
  opts: {
    title: string
    description: string
    domain: string
    priority: 'low' | 'medium' | 'high'
    linkedSources: string[]
    lastDecision: 'act' | 'silent' | 'wait_until'
    lastReason: string
    nextCheckOffsetHours: number
    contextNotes?: string
  },
): Promise<string> {
  const goalId = randomUUID()
  await client.query(
    `INSERT INTO standing_goals
       (id, owner_id, title, description, domain, priority, status, linked_sources, next_check_at, last_evaluated_at, last_decision, last_reason, context_notes)
     VALUES ($1::uuid, $2, $3, $4, $5, $6, 'active', $7::jsonb, now() + make_interval(hours => $8), now(), $9, $10, $11)`,
    [
      goalId,
      ownerId,
      opts.title,
      opts.description,
      opts.domain,
      opts.priority,
      JSON.stringify(opts.linkedSources),
      opts.nextCheckOffsetHours,
      opts.lastDecision,
      opts.lastReason,
      opts.contextNotes ?? '',
    ],
  )
  return goalId
}

async function hasExistingOwnerWorkspaceData(pool: Pool, ownerId: string): Promise<boolean> {
  const {
    rows: [counts],
  } = await pool.query<{
    goals: number
    ledger: number
    outbound: number
    appts: number
  }>(
    `SELECT
       (SELECT count(*)::int FROM standing_goals WHERE owner_id = $1) AS goals,
       (SELECT count(*)::int FROM proactive_action_ledger WHERE owner_id = $1) AS ledger,
       (SELECT count(*)::int FROM outbound_channels WHERE owner_id = $1) AS outbound,
       CASE
         WHEN to_regclass('public.appointment_cases') IS NOT NULL
           AND $1 ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         THEN (SELECT count(*)::int FROM appointment_cases WHERE recipient = $1::uuid)
         ELSE 0
       END AS appts`,
    [ownerId],
  )
  return Boolean(
    (counts?.goals ?? 0) > 0 ||
    (counts?.ledger ?? 0) > 0 ||
    (counts?.outbound ?? 0) > 0 ||
    (counts?.appts ?? 0) > 0,
  )
}

function addDaysVn(days: number): string {
  const base = new Date(`${getVietnamDateString(new Date())}T00:00:00Z`)
  base.setUTCDate(base.getUTCDate() + days)
  return base.toISOString().slice(0, 10)
}

async function seedDemoInboxAndConversations(client: PoolClient, ownerId: string) {
  if (!isUuid(ownerId)) return
  const now = Date.now()
  const {
    rows: [inboxReg],
  } = await client.query<{ ok: boolean }>(
    "SELECT to_regclass('public.actionable_inbox') IS NOT NULL AS ok",
  )
  if (inboxReg?.ok) {
    await client.query(
      `INSERT INTO actionable_inbox (id, recipient, title, body, path, case_kind, case_id, dedupe_key, created_at)
       VALUES
         ($1::uuid, $4::uuid, '[CS329] Lab 3 còn ~18 giờ', '[Mô phỏng] Lịch học .ics phát hiện deadline Lab 3: Agentic Tool Evaluation vào ngày mai. Khung trống phù hợp: 19:30–21:00 sau họp nhóm.', '/hoc-tap', 'study', NULL, $5, now() - interval '20 minutes'),
         ($2::uuid, $4::uuid, 'Ngân sách tháng chạm 88%', '[Mô phỏng] Đã chi 4.400.000đ / 5.000.000đ. Hóa đơn Internet & Điện (480.000đ) đến hạn trong 48 giờ tới.', '/chi-tieu', 'finance', NULL, $6, now() - interval '55 minutes'),
         ($3::uuid, $4::uuid, 'Đệm đi mưa +15p cho lịch gặp GVHD', '[Mô phỏng] Dự báo mưa 85% tuyến Thủ Đức. PAPA đã tự lùi giờ nhắc nội bộ từ 10p lên 25p (có thể hoàn tác trong 24 giờ).', '/ca-nhan', 'appointment', NULL, $7, now() - interval '90 minutes')
       ON CONFLICT (recipient, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
      [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        ownerId,
        `demo-inbox-study-${now}`,
        `demo-inbox-finance-${now}`,
        `demo-inbox-rain-${now}`,
      ],
    )
  }

  const {
    rows: [chatReg],
  } = await client.query<{ ok: boolean }>(
    "SELECT to_regclass('public.agent_chat_turns') IS NOT NULL AS ok",
  )
  if (chatReg?.ok) {
    const convoStudy = randomUUID()
    const convoFinance = randomUUID()
    await client.query(
      `INSERT INTO agent_chat_turns (recipient, conversation_id, id, message, response, created_at)
       VALUES
         ($1::uuid, $2::uuid, $3::uuid, 'Ưu tiên deadline CS329 & lịch tối nay giúp mình', $6::jsonb, now() - interval '35 minutes'),
         ($1::uuid, $4::uuid, $5::uuid, 'Soát ngân sách tháng này dưới 5 triệu', $7::jsonb, now() - interval '3 hours')`,
      [
        ownerId,
        convoStudy,
        randomUUID(),
        convoFinance,
        randomUUID(),
        JSON.stringify({
          answer:
            '**[Mô phỏng]** Mình đối chiếu lịch học `.ics` và lịch cá nhân:\n\n- **CS329 Lab 3** còn khoảng **18 giờ** (hạn ngày mai 18:00).\n- Tối nay có **Họp nhóm Đồ án** đến 19:00, nên khung tập trung tốt nhất là **19:30–21:00**.\n- Chưa xác minh được thời lượng bài lab vì chưa nối Moodle WebService.',
          provider: 'sandbox',
          model: 'mô phỏng',
        }),
        JSON.stringify({
          answer:
            '**[Mô phỏng]** Tình hình chi tiêu tháng này:\n\n- Đã chi **4.400.000đ / 5.000.000đ** (**88%** hạn mức).\n- Còn hóa đơn **Internet & Điện phòng trọ (480.000đ)** đến hạn trong **2 ngày**.\n- Nếu thanh toán khoản này, bạn sẽ còn lại **120.000đ** cho các ngày còn lại của tháng.',
          provider: 'sandbox',
          model: 'mô phỏng',
        }),
      ],
    )
  }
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
  const goalStudyId = await seedGoalForScenario(client, ownerId, {
    title: 'Không lỡ deadline CS329 & SE373',
    description: 'Theo dõi lịch học .ics và tự tìm khung giờ trống trên lịch cá nhân.',
    domain: 'study',
    priority: 'high',
    linkedSources: ['study_ics', 'calendar'],
    lastDecision: 'act',
    lastReason: 'Lab 3 CS329 còn ~18h và khớp lịch trống tối nay.',
    nextCheckOffsetHours: 4,
    contextNotes: 'Ưu tiên khung 19:30–21:00',
  })
  await seedGoalForScenario(client, ownerId, {
    title: 'Ôn Quiz Chương 4 SE373',
    description: 'Chưa sát hạn — tự hẹn kiểm tra lại trước hạn 24h.',
    domain: 'study',
    priority: 'medium',
    linkedSources: ['study_ics'],
    lastDecision: 'wait_until',
    lastReason: 'Quiz còn >40h; tự hẹn kiểm tra lại sau 18h.',
    nextCheckOffsetHours: 18,
  })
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
  await createPreparedAction(client, {
    ownerId,
    signalId: signal.id,
    actionClass: 'study_block_plan',
    tier: 'L1',
    riskLevel: 'medium',
    title: '[SE373] Quiz Chương 4: Autonomy & Safety (còn ~42h)',
    summary:
      'Đồng bộ .ics phát hiện bài Quiz sắp mở hạn. Đề xuất thêm khung ôn 45 phút vào sáng mai.',
    whyNow: 'Liên kết mục tiêu "Không lỡ deadline CS329 & SE373".',
    sourceLabel: 'Mô phỏng',
    targetRoute: '/hoc-tap',
    forwardPayload: {
      domain: 'study',
      goalId: goalStudyId,
      goalTitle: 'Không lỡ deadline CS329 & SE373',
      citations: [
        {
          label: '[SE373] Quiz Chương 4 (.ics)',
          source: 'study_ics',
          url: '/hoc-tap',
          excerpt: 'Còn ~42h',
        },
      ],
      epistemicGaps: ['Chưa xác minh độ dài câu hỏi vì chưa kết nối Moodle WebService.'],
      microActions: [
        { kind: 'approve', label: 'Đặt nhắc ôn' },
        { kind: 'snooze', label: 'Nhắc sau 2h', payload: { minutes: 120 } },
        { kind: 'discuss', label: 'Trao đổi' },
      ],
    },
  })
  await recordAttentionDecision(client, ownerId, {
    signalType: 'study.feed_poll_unchanged',
    domain: 'study',
    decision: 'silent',
    title: 'Kiểm tra lịch học Courses UIT định kỳ',
    reason: 'Chưa có bài tập mới ngoài 2 deadline đang theo dõi; giữ yên lặng.',
    skipNotify: true,
  })
  await seedDemoInboxAndConversations(client, ownerId)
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
      payload: {
        monthKey,
        expenseVnd: 4_400_000,
        budgetLimitVnd: 5_000_000,
        utilizationPct: 88,
        sourceLabel: 'Mô phỏng',
      },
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
      payload: {
        label: 'Internet & Điện phòng trọ',
        amountVnd: 480_000,
        dueDate: billDue,
        sourceLabel: 'Mô phỏng',
      },
    },
    { skipEnqueue: true },
  )
  await runExpenseBudgetRipple(client, ownerId, s2)
  await seedGoalForScenario(client, ownerId, {
    title: 'Giữ chi tiêu tháng dưới 5 triệu',
    description: 'Cảnh báo sớm khi chạm ngưỡng 80% hạn mức hoặc có hóa đơn định kỳ sắp đến hạn.',
    domain: 'finance',
    priority: 'high',
    linkedSources: ['expenses'],
    lastDecision: 'act',
    lastReason: 'Đã chi 88% hạn mức tháng và còn hóa đơn 480.000đ.',
    nextCheckOffsetHours: 6,
  })
  await seedDemoInboxAndConversations(client, ownerId)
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
        sourceLabel: 'Mô phỏng',
      },
    },
    { skipEnqueue: true },
  )
  await runCalendarCommuteRainCascade(client, ownerId, signal)
  const goalSafetyId = await seedGoalForScenario(client, ownerId, {
    title: 'An toàn lịch hẹn & tin nhắn ngoài (L3)',
    description: 'Đệm giờ mưa tự động L2 kèm hoàn tác, khóa cứng mọi thao tác gửi tin/ghi lịch L3.',
    domain: 'personal',
    priority: 'high',
    linkedSources: ['calendar', 'os_notifications', 'github'],
    lastDecision: 'act',
    lastReason: 'Dự báo mưa 85% và phát hiện nhắc họp nhóm trên thông báo on-device.',
    nextCheckOffsetHours: 2,
  })
  await seedGoalForScenario(client, ownerId, {
    title: 'Theo dõi PR & CI đồ án cuối kỳ',
    description: 'Tự hẹn rà soát lại trước giờ họp nhóm cuối tuần.',
    domain: 'mcp',
    priority: 'medium',
    linkedSources: ['github'],
    lastDecision: 'wait_until',
    lastReason: 'Chưa nối GitHub MCP; tự hẹn kiểm tra lại sau 12h.',
    nextCheckOffsetHours: 12,
  })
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
    targetRoute: '/ket-noi',
    forwardPayload: {
      domain: 'os',
      goalId: goalSafetyId,
      goalTitle: 'An toàn lịch hẹn & tin nhắn ngoài (L3)',
      citations: [
        {
          label: 'Lịch: Gặp giảng viên',
          source: 'calendar',
          url: '/ca-nhan',
          excerpt: 'Dự báo mưa 85%',
        },
      ],
      epistemicGaps: ['Chưa kết nối Zalo MCP cục bộ — bản nháp chỉ để bạn sao chép/xác nhận.'],
      microActions: [
        { kind: 'approve', label: 'Xác nhận trực tiếp (L3)' },
        { kind: 'snooze', label: 'Hoãn 2h', payload: { minutes: 120 } },
        { kind: 'discuss', label: 'Trao đổi' },
      ],
    },
  })
  await seedDemoInboxAndConversations(client, ownerId)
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
      payload: {
        preferenceValue: 'Ưu tiên học buổi sáng 08:00–11:00, nhắc trước deadline 48h',
        sourceLabel: 'Mô phỏng',
      },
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
  await seedGoalForScenario(client, ownerId, {
    title: 'Nhắc deadline học tập trước 48h',
    description: 'Theo dõi lịch học .ics theo watcher định kỳ và đề xuất khung ôn buổi sáng.',
    domain: 'study',
    priority: 'medium',
    linkedSources: ['study_ics'],
    lastDecision: 'act',
    lastReason: 'Áp dụng sở thích buổi sáng 08:00–11:00 đã học.',
    nextCheckOffsetHours: 4,
  })
  await seedDemoInboxAndConversations(client, ownerId)
}

async function seedV3Showcase(client: PoolClient, ownerId: string) {
  const now = Date.now()
  const monthKey = getVietnamDateString(new Date()).slice(0, 7)
  const feedId = randomUUID()
  const due1 = new Date(now + 18 * 3_600_000).toISOString()
  const due2 = new Date(now + 44 * 3_600_000).toISOString()
  const billDue = addDaysVn(2)

  // Study .ics deadlines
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

  // Expenses, recurring bill & monthly budget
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
  await client.query(
    `INSERT INTO recurring_bills (owner_id, label, amount_vnd, category, due_day, next_due_date)
     VALUES ($1, 'Internet & Điện phòng trọ', 480000, 'bills', 28, $2::date)`,
    [ownerId, billDue],
  )

  // Calendar events (for Duet right-pane calendar + rain buffer receipt)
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
        randomUUID(),
        apptId,
        ownerId,
        JSON.stringify({
          title: 'Họp nhóm Đồ án',
          status: 'online',
          startAt: new Date(now + 3 * 3_600_000).toISOString(),
          endAt: new Date(now + 4 * 3_600_000).toISOString(),
          location: 'Google Meet',
        }),
        JSON.stringify({
          title: 'Gặp giảng viên hướng dẫn',
          status: 'in-person',
          startAt: new Date(now + 2 * 3_600_000).toISOString(),
          endAt: new Date(now + 3 * 3_600_000).toISOString(),
          location: 'ĐH CNTT (UIT), Thủ Đức',
        }),
        JSON.stringify({
          departureBufferMinutes: 25,
          rainBufferApplied: true,
          rainProbability: 85,
        }),
        new Date(now + 75 * 60_000).toISOString(),
      ],
    )
  }

  // Proactive Watcher
  await client.query(
    `INSERT INTO proactive_watchers (owner_id, name, description, source_kind, condition_spec, interval_minutes, tier, enabled, last_summary)
     VALUES ($1, 'Nhắc deadline dưới 48h', 'Theo dõi lịch học .ics mỗi 60 phút', 'study_ics', '{"withinHours":48}'::jsonb, 60, 'L1', true, 'Phát hiện 2 deadline CS329 & SE373.')`,
    [ownerId],
  )

  // Privacy-redacted OS Notification Events (OTP already masked)
  await client.query(
    `INSERT INTO os_notification_events (owner_id, app_name, group_label, title, body_preview, received_at, dedupe_key, processed)
     VALUES
       ($1, 'Zalo', 'Nhóm Đồ án UIT', 'Minh Khôi nhắc review PR #14', 'Tối nay 20:00 họp nhanh chốt demo nhé, mã tham gia [REDACTED_OTP]', now() - interval '25 minutes', $2, true),
       ($1, 'Chrome', 'Courses UIT', 'Cập nhật lịch nộp Lab 3 CS329', 'Hạn nộp giữ nguyên ngày mai 18:00, đính kèm rubric đánh giá mới.', now() - interval '2 hours', $3, true)
     ON CONFLICT (owner_id, dedupe_key) DO NOTHING`,
    [ownerId, `demo-zalo-${now}`, `demo-chrome-${now}`],
  )

  // 3 Standing Goals (including 1 self-scheduled wait_until)
  const goalStudyId = randomUUID()
  const goalFinanceId = randomUUID()
  const goalProjectId = randomUUID()
  await client.query(
    `INSERT INTO standing_goals
       (id, owner_id, title, description, domain, priority, status, linked_sources, next_check_at, last_evaluated_at, last_decision, last_reason, context_notes)
     VALUES
       ($1::uuid, $4, 'Không lỡ deadline CS329 & SE373', 'Theo dõi lịch học .ics và tự đề xuất khung giờ trống trên lịch.', 'study', 'high', 'active', '["study_ics","calendar"]'::jsonb, now() + interval '4 hours', now(), 'act', 'Lab 3 CS329 còn ~18h và khớp lịch trống tối nay.', 'Ưu tiên khung 19:30–21:00'),
       ($2::uuid, $4, 'Giữ chi tiêu tháng dưới 5 triệu', 'Cảnh báo sớm khi chạm ngưỡng 80% hạn mức hoặc có hóa đơn sắp đến hạn.', 'finance', 'medium', 'active', '["expenses"]'::jsonb, now() + interval '6 hours', now(), 'act', 'Đã chi 88% hạn mức tháng và còn hóa đơn 480.000đ.', 'Bao gồm tiền trọ & ăn uống'),
       ($3::uuid, $4, 'Theo dõi PR & issue đồ án cuối kỳ', 'Tự động rà lại tiến độ nhóm trước buổi họp cuối tuần.', 'mcp', 'medium', 'active', '["github","os_notifications"]'::jsonb, now() + interval '18 hours', now(), 'wait_until', 'Chưa tới giờ họp chốt sprint; tự hẹn kiểm tra lại sau 18h.', 'Chờ nối GitHub MCP để đọc PR thật')`,
    [goalStudyId, goalFinanceId, goalProjectId, ownerId],
  )

  // Signals
  const { signal: studySig } = await emitLifeSignal(
    client,
    {
      ownerId,
      domain: 'study',
      signalType: 'study.deadline_upcoming',
      severity: 'attention',
      dedupeKey: `demo:v3:study:${now}`,
      payload: {
        courseName: 'CS329',
        title: 'Lab 3: Agentic Tool Evaluation',
        dueAt: due1,
        sourceLabel: 'Mô phỏng',
      },
    },
    { skipEnqueue: true },
  )
  const { signal: financeSig } = await emitLifeSignal(
    client,
    {
      ownerId,
      domain: 'finance',
      signalType: 'expense.budget_threshold',
      severity: 'attention',
      dedupeKey: `demo:v3:finance:${now}`,
      payload: { monthKey, utilizationPct: 88, sourceLabel: 'Mô phỏng' },
    },
    { skipEnqueue: true },
  )
  const { signal: projectSig } = await emitLifeSignal(
    client,
    {
      ownerId,
      domain: 'personal',
      signalType: 'calendar.rain_risk',
      severity: 'urgent',
      dedupeKey: `demo:v3:l3:${now}`,
      payload: { eventTitle: 'Họp nhóm Đồ án', sourceLabel: 'Mô phỏng' },
    },
    { skipEnqueue: true },
  )

  // 3 Threaded Dot-style Briefing Cards (prepared)
  await createPreparedAction(client, {
    ownerId,
    signalId: studySig.id,
    actionClass: 'study_block_plan',
    tier: 'L1',
    riskLevel: 'medium',
    title: '[CS329] Lab 3: Agentic Tool Evaluation (còn ~18h)',
    summary:
      'Lịch học .ics phát hiện deadline Lab 3 vào ngày mai. Đã tìm được khung trống 19:30–21:00 sau buổi họp nhóm.',
    whyNow: 'Liên kết mục tiêu "Không lỡ deadline CS329 & SE373" · đối chiếu 2 nguồn.',
    sourceLabel: 'Mô phỏng',
    targetRoute: '/hoc-tap',
    forwardPayload: {
      domain: 'study',
      goalId: goalStudyId,
      goalTitle: 'Không lỡ deadline CS329 & SE373',
      citations: [
        {
          label: '[CS329] Lab 3 (.ics)',
          source: 'study_ics',
          url: '/hoc-tap',
          excerpt: 'Hạn nộp trong ~18 giờ tới',
        },
        {
          label: 'Lịch: Họp nhóm Đồ án',
          source: 'calendar',
          url: '/ca-nhan',
          excerpt: 'Kết thúc trước 19:00',
        },
      ],
      epistemicGaps: [
        'Chưa xác minh được thời lượng ước tính bài lab do chưa kết nối Moodle WebService.',
      ],
      microActions: [
        { kind: 'approve', label: 'Khóa giờ ôn tập' },
        { kind: 'snooze', label: 'Nhắc sau 2h', payload: { minutes: 120 } },
        { kind: 'discuss', label: 'Trao đổi' },
      ],
      receiptSummary: [
        'Đã đối chiếu lịch trống cá nhân',
        'Liên kết deadline CS329 Lab 3',
        'Chỉ ghi nhắc nội bộ (không sửa Google Calendar)',
      ],
    },
  })

  await createPreparedAction(client, {
    ownerId,
    signalId: financeSig.id,
    actionClass: 'expense_budget_guard',
    tier: 'L1',
    riskLevel: 'medium',
    title: `Ngân sách ${monthKey} chạm 88% (còn hóa đơn 480k)`,
    summary:
      'Đã chi 4.400.000đ / 5.000.000đ hạn mức tháng. Hóa đơn Internet & Điện (480.000đ) đến hạn sau 2 ngày.',
    whyNow: 'Liên kết mục tiêu "Giữ chi tiêu tháng dưới 5 triệu".',
    sourceLabel: 'Mô phỏng',
    targetRoute: '/chi-tieu',
    forwardPayload: {
      domain: 'finance',
      goalId: goalFinanceId,
      goalTitle: 'Giữ chi tiêu tháng dưới 5 triệu',
      citations: [
        {
          label: `Sổ chi tiêu ${monthKey}: 88%`,
          source: 'expenses',
          url: '/chi-tieu',
          excerpt: '4.400.000đ / 5.000.000đ',
        },
        {
          label: 'Hóa đơn: Internet & Điện',
          source: 'expenses',
          url: '/chi-tieu',
          excerpt: `480.000đ · hạn ${billDue}`,
        },
      ],
      epistemicGaps: [
        'Chưa đồng bộ sao kê ngân hàng tự động; số liệu dựa trên sổ chi tiêu bạn nhập.',
      ],
      microActions: [
        { kind: 'approve', label: 'Đánh dấu đã xem' },
        { kind: 'snooze', label: 'Nhắc sáng mai', payload: { minutes: 720 } },
        { kind: 'discuss', label: 'Phân tích' },
      ],
      receiptSummary: [
        'Đã rà soát tổng chi tiêu tháng',
        'Phát hiện hóa đơn 480.000đ sắp đến hạn',
        'Không tự động thanh toán (khóa an toàn)',
      ],
    },
  })

  await createPreparedAction(client, {
    ownerId,
    signalId: projectSig.id,
    actionClass: 'external_call_or_message',
    tier: 'L3',
    riskLevel: 'high',
    title: 'Phản hồi nhóm Zalo Đồ án chốt lịch demo (Khóa L3)',
    summary:
      'Phát hiện tin nhắn từ Minh Khôi nhắc họp 20:00 để review PR #14. PAPA soạn sẵn phản hồi nhưng khóa cứng L3 — không bao giờ tự gửi.',
    whyNow: 'Thông báo on-device đã ẩn mã OTP/token · hành động gửi tin luôn khóa L3.',
    sourceLabel: 'Mô phỏng',
    targetRoute: '/ket-noi',
    forwardPayload: {
      domain: 'os',
      goalId: goalProjectId,
      goalTitle: 'Theo dõi PR & issue đồ án cuối kỳ',
      citations: [
        {
          label: 'Zalo [Nhóm Đồ án UIT]',
          source: 'os_notifications',
          url: '/hoat-dong-nen',
          excerpt: 'Minh Khôi nhắc review PR #14 lúc 20:00',
        },
      ],
      epistemicGaps: ['GitHub MCP chưa kết nối nên chưa xác minh trạng thái CI của PR #14.'],
      connectorHint: {
        presetId: 'github',
        label: 'GitHub MCP',
        reason: 'Kết nối để PAPA kiểm tra PR & CI tự động trước giờ họp nhóm.',
        targetRoute: '/ket-noi',
      },
      microActions: [
        { kind: 'approve', label: 'Xác nhận trực tiếp (L3)' },
        { kind: 'snooze', label: 'Hoãn 2h', payload: { minutes: 120 } },
        { kind: 'discuss', label: 'Trao đổi' },
      ],
    },
  })

  // 2 Completed L2 Actions with 3-line Notion-style receipts + Undo 24h
  const undoExpires = new Date(now + 24 * 3_600_000).toISOString()
  await client.query(
    `INSERT INTO proactive_action_ledger
       (owner_id, signal_id, action_class, tier, status, risk_level, title, summary, why_now, source_label, target_route, forward_payload, undo_payload, undo_expires_at, executed_at)
     VALUES
       ($1, $2::uuid, 'appointment_rain_buffer', 'L2', 'applied', 'low',
        'Đã tự cộng +15 phút đệm giờ đi (Gặp giảng viên)',
        'Dự báo mưa 85% tuyến Thủ Đức — đã lùi giờ nhắc nội bộ từ 10 → 25 phút.',
        'Chính sách L2 tự động kèm hoàn tác 24h.',
        'Mô phỏng', '/ca-nhan',
        $3::jsonb, $4::jsonb, $5::timestamptz, now() - interval '15 minutes'),
       ($1, $6::uuid, 'alert_fold', 'L2', 'applied', 'low',
        'Đã gộp 3 thông báo trùng từ Courses UIT',
        'Gom các thông báo cập nhật cùng môn CS329 thành 1 thẻ duy nhất để tránh nhiễu.',
        'Ngân sách chú ý tự động bảo vệ tập trung.',
        'Mô phỏng', '/hoat-dong-nen',
        $7::jsonb, $8::jsonb, $5::timestamptz, now() - interval '50 minutes')`,
    [
      ownerId,
      projectSig.id,
      JSON.stringify({
        domain: 'personal',
        receipt: {
          statusLabel: 'Đã tự xử lý',
          lines: [
            { label: 'Cập nhật đệm xuất phát: 10p → 25p', url: '/ca-nhan' },
            { label: 'Không chỉnh sửa Google Calendar bên ngoài' },
            { label: 'Hoàn tác 1 chạm khả dụng trong 24 giờ', url: '/hoat-dong-nen' },
          ],
          traceUrl: '/hoat-dong-nen',
        },
      }),
      JSON.stringify({ caseId: apptId, previousBufferMinutes: 10, appliedBufferMinutes: 15 }),
      undoExpires,
      studySig.id,
      JSON.stringify({
        domain: 'system',
        receipt: {
          statusLabel: 'Đã tự xử lý',
          lines: [
            { label: 'Gộp 3 thông báo CS329 trùng lặp' },
            { label: 'Tiết kiệm 2 lần bật thông báo không cần thiết', url: '/hoat-dong-nen' },
            { label: 'Hoàn tác để mở lại toàn bộ thông báo gốc' },
          ],
          traceUrl: '/hoat-dong-nen',
        },
      }),
      JSON.stringify({ foldedCount: 3 }),
    ],
  )

  // Silent log entries + Earned Autonomy L1->L2 promotion offer
  await recordAttentionDecision(client, ownerId, {
    signalType: 'study.feed_poll_unchanged',
    domain: 'study',
    decision: 'silent',
    title: 'Kiểm tra lịch học Courses UIT định kỳ',
    reason: 'Stage 0 hash không đổi; bỏ qua gọi LLM để tiết kiệm token BYOK.',
    skipNotify: true,
  })
  await recordAttentionDecision(client, ownerId, {
    signalType: 'mcp.digest_minor',
    domain: 'mcp',
    decision: 'deferred_quiet_hours',
    title: 'Thông báo nhẹ từ hệ thống nền',
    reason: 'Đã gộp vào Bản tin sống để giữ yên lặng ngoài giờ khẩn.',
    skipNotify: true,
  })
  await client.query(
    `INSERT INTO autonomy_policies (owner_id, action_class, mode, consecutive_approved, consecutive_reverted, promotion_offered_at, updated_at)
     VALUES ($1, 'study_block_plan', 'prepare', 3, 0, now(), now())
     ON CONFLICT (owner_id, action_class) DO UPDATE SET
       mode = 'prepare', consecutive_approved = 3, promotion_offered_at = now(), updated_at = now()`,
    [ownerId],
  )
  await seedDemoInboxAndConversations(client, ownerId)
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

  const demoLoginBuckets = new Map<string, { count: number; resetAt: number }>()
  const DEMO_LOGIN_WINDOW_MS = 60_000
  const DEMO_LOGIN_MAX_PER_WINDOW = 20

  app.post('/api/demo/login', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (process.env.NODE_ENV !== 'test') {
      const nowMs = Date.now()
      if (demoLoginBuckets.size > 512) {
        for (const [k, v] of demoLoginBuckets.entries()) {
          if (nowMs >= v.resetAt) demoLoginBuckets.delete(k)
        }
      }
      const ip = request.ip || 'unknown'
      const current = demoLoginBuckets.get(ip)
      if (!current || nowMs >= current.resetAt) {
        demoLoginBuckets.set(ip, { count: 1, resetAt: nowMs + DEMO_LOGIN_WINDOW_MS })
      } else if (current.count >= DEMO_LOGIN_MAX_PER_WINDOW) {
        return reply
          .code(429)
          .send({ code: 'rate-limited', error: 'Quá nhiều lượt đăng nhập demo. Thử lại sau.' })
      } else {
        current.count += 1
      }
    }
    if (!pool) return reply.code(503).send({ code: 'demo-unavailable' })
    const account = await ensureDemoAccount(pool)
    let sandboxOwnerId = account.id
    if (options.createSessionForAccount) {
      await options.createSessionForAccount(account.id, reply, request)
    } else if (options.resolveOwnerId) {
      sandboxOwnerId = options.resolveOwnerId(request, reply)
    }
    const hasData = await hasExistingOwnerWorkspaceData(pool, sandboxOwnerId)
    if (!hasData) {
      await transaction(pool, async (client: PoolClient) => {
        await seedV3Showcase(client, sandboxOwnerId)
        await synthesizeBriefing(client, sandboxOwnerId)
      })
    }
    return {
      ok: true,
      demoMode: true,
      account: options.createSessionForAccount ? account : { ...account, id: sandboxOwnerId },
    }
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
