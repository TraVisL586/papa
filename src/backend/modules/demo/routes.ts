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
  applyL2AutoAction,
  createPreparedAction,
  emitLifeSignal,
  evaluateAttentionGate,
  getVietnamDateString,
  isUuid,
  notifyOwnerEvent,
  recordAttentionDecision,
  runCalendarCommuteRainCascade,
  runMemoryCascade,
  runWalletShoppingWorkshopRipple,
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
    id: 'proactive-triage',
    titleEn: 'Proactive Inbox & Ripple Triage',
    titleVi: 'Tổng hợp chủ động & Duyệt theo lô',
    summaryEn:
      'Seeds a real Wallet × Cart × Workshop shortfall, a 72h repayment check, and silent-log entries for 1-tap batch triage.',
    summaryVi:
      'Tạo hụt ngân sách chéo Ví × Giỏ hàng × Workshop, nhắc thu 72h và nhật ký yên lặng để thử duyệt nhanh theo lô.',
    targetRoute: '/',
  },
  {
    id: 'genui-shopping',
    titleEn: 'Duet Shopping & L2 Auto-Undo',
    titleVi: 'Duet Mua sắm & Tự xử lý kèm Hoàn tác',
    summaryEn:
      'Seeds a Brownie cart and applies an L2 branch restock swap with an active 24h Undo rollback handle pushed over SSE.',
    summaryVi:
      'Tạo giỏ Brownie và tự đổi sang chi nhánh vừa có hàng (L2) kèm nút Hoàn tác 24h đẩy trực tiếp qua SSE.',
    targetRoute: '/mua-sam',
  },
  {
    id: 'hitl-calendar',
    titleEn: 'Quiet Hours, Urgent Override & L3 Safety',
    titleVi: 'Giờ yên lặng, Cảnh báo khẩn & Khóa L3',
    summaryEn:
      'Defers non-urgent noise during an active meeting, breaks through for rain departure (+15m L2 buffer), and guards Google Calendar writes with L3.',
    summaryVi:
      'Hoãn tin không khẩn khi đang họp, đẩy cảnh báo mưa khẩn cấp (+15p đệm L2) và khóa ghi Google Calendar ở mức L3.',
    targetRoute: '/ca-nhan',
  },
  {
    id: 'adaptive-memory',
    titleEn: 'Memory Cascade & Earned Autonomy',
    titleVi: 'Lan truyền bộ nhớ & Tự chủ tích lũy',
    summaryEn:
      'Learns baking preferences, surfaces a calendar-safe Workshop match, offers an L1→L2 promotion chip, and wipes cleanly when AI Memory is turned off.',
    summaryVi:
      'Học sở thích làm bánh, gợi ý Workshop phù hợp, mở đề xuất thăng hạng L1→L2 và xóa sạch khi tắt AI Memory.',
    targetRoute: '/workshop',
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
       FROM app_accounts
       WHERE email = $1
       LIMIT 1
       FOR UPDATE`,
      [DEMO_ACCOUNT_EMAIL],
    )

    let account = existing.rows[0]
    if (!account) {
      const usernameTaken = await client.query<{ id: string }>(
        `SELECT id FROM app_accounts WHERE username = $1 LIMIT 1`,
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

  if (!options.resolveOwnerId) {
    return { ok: true, ownerId: demoAccount.id, account: demoAccount }
  }

  let callerId: string
  try {
    callerId = options.resolveOwnerId(request, reply)
  } catch {
    return { ok: false, status: 401, code: 'demo-login-required' }
  }

  if (callerId === demoAccount.id) {
    return { ok: true, ownerId: demoAccount.id, account: demoAccount }
  }

  // Never allow demo reset/seeding to mutate any real registered non-demo account.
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

  // In guest mode (no session creator), operate cleanly on the caller's ephemeral guest sandbox ID.
  return { ok: true, ownerId: callerId, account: demoAccount }
}

async function wipeSandboxOwnerData(client: PoolClient, ownerId: string) {
  await client.query('DELETE FROM proactive_attention_log WHERE owner_id = $1', [ownerId])
  await client.query('DELETE FROM proactive_briefings WHERE owner_id = $1', [ownerId])
  await client.query('DELETE FROM proactive_action_ledger WHERE owner_id = $1', [ownerId])
  await client.query('DELETE FROM autonomy_policies WHERE owner_id = $1', [ownerId])
  await client.query('DELETE FROM life_signals WHERE owner_id = $1', [ownerId])

  if (!isUuid(ownerId)) return

  const { rows: tables } = await client.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
    [
      [
        'finance_repayment_decisions',
        'finance_repayment_cases',
        'finance_cashflow_watches',
        'wallet_demo_transactions',
        'wallet_demo_sessions',
        'shopping_watches',
        'shopping_conversations',
        'shopping_stock_fixtures',
        'appointment_cases',
        'appointment_preferences',
        'workshop_conflict_alerts',
        'workshop_registrations',
        'workshop_watches',
        'workshop_profiles',
        'agent_conversational_memories',
        'actionable_inbox',
        'inbox_messages',
        'demo_cases',
      ],
    ],
  )
  const present = new Set(tables.map((row) => row.table_name))

  if (present.has('finance_repayment_decisions') && present.has('finance_repayment_cases')) {
    await client.query(
      'DELETE FROM finance_repayment_decisions WHERE case_id IN (SELECT id FROM finance_repayment_cases WHERE recipient = $1::uuid)',
      [ownerId],
    )
  }
  if (present.has('inbox_messages') && present.has('demo_cases')) {
    await client.query(
      'DELETE FROM inbox_messages WHERE case_id IN (SELECT id FROM demo_cases WHERE recipient = $1::uuid)',
      [ownerId],
    )
  }

  const recipientScoped = [
    'finance_repayment_cases',
    'finance_cashflow_watches',
    'wallet_demo_transactions',
    'wallet_demo_sessions',
    'shopping_watches',
    'shopping_conversations',
    'shopping_stock_fixtures',
    'appointment_cases',
    'appointment_preferences',
    'workshop_conflict_alerts',
    'workshop_registrations',
    'workshop_watches',
    'workshop_profiles',
    'actionable_inbox',
    'demo_cases',
  ] as const

  for (const table of recipientScoped) {
    if (present.has(table)) {
      await client.query(`DELETE FROM ${table} WHERE recipient = $1::uuid`, [ownerId])
    }
  }

  if (present.has('agent_conversational_memories')) {
    await client.query('DELETE FROM agent_conversational_memories WHERE owner_id = $1::uuid', [
      ownerId,
    ])
  }

  await client.query(
    `UPDATE app_accounts SET ai_memory_enabled = true
     WHERE id = $1::uuid AND email = $2`,
    [ownerId, DEMO_ACCOUNT_EMAIL],
  )
}

function addDaysVietnamDate(days: number): string {
  const base = new Date(`${getVietnamDateString(new Date())}T00:00:00Z`)
  base.setUTCDate(base.getUTCDate() + days)
  return base.toISOString().slice(0, 10)
}

async function seedProactiveTriage(client: PoolClient, ownerId: string) {
  const elecDue = addDaysVietnamDate(3)
  const waterDue = addDaysVietnamDate(5)
  const billJson = {
    electricity: { amountVnd: 920_000, dueDate: elecDue, paid: false },
    water: { amountVnd: 180_000, dueDate: waterDue, paid: false },
  }

  if (isUuid(ownerId)) {
    await client.query(
      `INSERT INTO wallet_demo_sessions (recipient, revision, balance_vnd, balance_recorded_at, balance_revision, bill)
       VALUES ($1::uuid, 1, 1650000, now(), 1, $2::jsonb)
       ON CONFLICT (recipient) DO UPDATE SET
         revision = wallet_demo_sessions.revision + 1,
         balance_vnd = EXCLUDED.balance_vnd,
         balance_recorded_at = now(),
         balance_revision = wallet_demo_sessions.revision + 1,
         bill = EXCLUDED.bill`,
      [ownerId, JSON.stringify(billJson)],
    )

    const cartConversation = {
      state: { dish: 'Brownie socola', branch: 'Abby Quận 1', budget: 500_000 },
      view: {
        revision: 1,
        plan: {
          dish: 'Brownie socola',
          branch: 'Abby Quận 1',
          total: 480_000,
          complete: true,
          online: true,
          items: [
            { id: 561181, sku: 'B12191', name: 'Set brownie mini', quantity: 2, price: 195_000 },
            {
              id: 477036,
              sku: 'B5217',
              name: 'Trứng gà ta hộp 10 quả',
              quantity: 1,
              price: 90_000,
            },
          ],
        },
        history: [],
      },
    }
    await client.query(
      `INSERT INTO shopping_conversations (recipient, conversation)
       VALUES ($1::uuid, $2::jsonb)
       ON CONFLICT (recipient) DO UPDATE SET conversation = EXCLUDED.conversation`,
      [ownerId, JSON.stringify(cartConversation)],
    )

    const workshopStart = new Date(Date.now() + 2 * 86_400_000)
    const workshopEnd = new Date(workshopStart.getTime() + 2 * 3_600_000)
    await client.query(
      `INSERT INTO workshop_watches
         (id, recipient, event_slug, event_name, event_location, starts_at, ends_at, amount_vnd, state, last_reason)
       VALUES ($1::uuid, $2::uuid, 'papa-baking-weekend', 'Workshop Làm Bánh Sourdough Cuối Tuần',
               'Nhà Văn hóa Thanh Niên, Quận 1, TP.HCM', $3, $4, 450000, 'interested', 'Đang theo dõi chỗ trống')
       ON CONFLICT (recipient, event_slug) DO UPDATE SET
         amount_vnd = EXCLUDED.amount_vnd, state = 'interested', updated_at = now()`,
      [randomUUID(), ownerId, workshopStart.toISOString(), workshopEnd.toISOString()],
    )

    const repaymentId = randomUUID()
    const advanceOccurredAt = new Date(Date.now() - 74 * 3_600_000).toISOString()
    await client.query(
      `INSERT INTO finance_repayment_cases
         (id, recipient, scenario, config, advance_id, reference, evidence, status, revision, review_at)
       VALUES ($1::uuid, $2::uuid, 'group', $3::jsonb, 'demo-adv-72h', 'DINNER-72H', $4::jsonb, 'missing', 1, now())
       ON CONFLICT (recipient, advance_id) DO UPDATE SET status = 'missing', review_at = now()`,
      [
        repaymentId,
        ownerId,
        JSON.stringify({ label: 'Chia tiền ăn tối nhóm bạn (72h)', expectedVnd: 450_000 }),
        JSON.stringify({
          advance: {
            label: 'Chia tiền ăn tối nhóm bạn',
            amountVnd: 450_000,
            occurredAt: advanceOccurredAt,
          },
          participants: [
            { label: 'Linh Trần', expectedVnd: 450_000, receivedVnd: 0, status: 'unpaid' },
          ],
        }),
      ],
    )
  }

  const { signal } = await emitLifeSignal(
    client,
    {
      ownerId,
      domain: 'finance',
      signalType: 'wallet.shortfall_check',
      severity: 'attention',
      dedupeKey: `demo:proactive-triage:shortfall:${Date.now()}`,
      payload: {
        balanceVnd: 1_650_000,
        upcomingBillsVnd: 1_100_000,
        activeCartVnd: 480_000,
        interestedWorkshopsVnd: 450_000,
      },
    },
    { skipEnqueue: true },
  )

  await runWalletShoppingWorkshopRipple(client, ownerId, signal)

  await createPreparedAction(client, {
    ownerId,
    signalId: signal.id,
    actionClass: 'repayment_reminder',
    tier: 'L1',
    riskLevel: 'medium',
    title: 'Đối soát khoản 450.000đ từ Linh Trần (đã quá 72 giờ)',
    summary:
      'Khoản chia tiền ăn tối 450.000đ đã quá mốc 72 giờ chưa thấy giao dịch về ví. Nếu thu về sẽ bù trọn khoản hụt 380.000đ.',
    whyNow: 'Vừa vượt ngưỡng kiểm tra 72 giờ và liên quan trực tiếp tới hụt ngân sách tuần này.',
    sourceLabel: 'Mô phỏng',
    targetRoute: '/tai-chinh',
    forwardPayload: {
      domain: 'finance',
      signalType: 'repayment.overdue_72h',
      expectedVnd: 450_000,
      participant: 'Linh Trần',
    },
  })

  await recordAttentionDecision(client, ownerId, {
    signalType: 'shopping.price_watch_minor',
    domain: 'shopping',
    decision: 'deferred_quiet_hours',
    title: 'Biến động giá nhỏ (-3.000đ) mặt hàng đường bột',
    reason: 'Đang trong giờ yên lặng (22:00–07:00 Asia/Ho_Chi_Minh); đã gộp vào Bản tin.',
    skipNotify: true,
  })

  await recordAttentionDecision(client, ownerId, {
    signalType: 'workshop.digest_check',
    domain: 'workshop',
    decision: 'silent',
    title: 'Kiểm tra định kỳ 14 lớp workshop cuối tuần',
    reason: 'Chưa có lớp nào khớp ngân sách & lịch trống tốt hơn lựa chọn hiện tại; giữ yên lặng.',
    skipNotify: true,
  })
}

async function seedGenuiShopping(client: PoolClient, ownerId: string) {
  if (isUuid(ownerId)) {
    await client.query(
      `INSERT INTO wallet_demo_sessions (recipient, revision, balance_vnd, balance_recorded_at, balance_revision, bill)
       VALUES ($1::uuid, 1, 2500000, now(), 1, $2::jsonb)
       ON CONFLICT (recipient) DO UPDATE SET
         revision = wallet_demo_sessions.revision + 1,
         balance_vnd = EXCLUDED.balance_vnd,
         balance_recorded_at = now(),
         balance_revision = wallet_demo_sessions.revision + 1,
         bill = EXCLUDED.bill`,
      [
        ownerId,
        JSON.stringify({
          electricity: { amountVnd: 650_000, dueDate: addDaysVietnamDate(10), paid: false },
          water: { amountVnd: 150_000, dueDate: addDaysVietnamDate(12), paid: false },
        }),
      ],
    )

    const updatedConversation = {
      state: { dish: 'Brownie socola', branch: 'Abby Quận 1', budget: 400_000 },
      view: {
        revision: 2,
        plan: {
          dish: 'Brownie socola',
          branch: 'Abby Quận 1',
          total: 320_000,
          complete: true,
          online: true,
          items: [
            { id: 561181, sku: 'B12191', name: 'Set brownie mini', quantity: 2, price: 115_000 },
            {
              id: 477036,
              sku: 'B5217',
              name: 'Trứng gà ta hộp 10 quả',
              quantity: 1,
              price: 90_000,
            },
          ],
        },
        history: [],
      },
    }
    await client.query(
      `INSERT INTO shopping_conversations (recipient, conversation)
       VALUES ($1::uuid, $2::jsonb)
       ON CONFLICT (recipient) DO UPDATE SET conversation = EXCLUDED.conversation`,
      [ownerId, JSON.stringify(updatedConversation)],
    )
  }

  await client.query(
    `INSERT INTO autonomy_policies (owner_id, action_class, mode, updated_at)
     VALUES ($1, 'shopping_branch_swap', 'auto_with_undo', now())
     ON CONFLICT (owner_id, action_class) DO UPDATE SET mode = 'auto_with_undo', updated_at = now()`,
    [ownerId],
  )

  const { signal } = await emitLifeSignal(
    client,
    {
      ownerId,
      domain: 'shopping',
      signalType: 'shopping.restock_detected',
      severity: 'attention',
      dedupeKey: `demo:genui-shopping:restock:${Date.now()}`,
      payload: {
        dish: 'Brownie socola',
        previousBranch: 'Abby Quận 3',
        nextBranch: 'Abby Quận 1',
        savedVnd: 25_000,
      },
    },
    { skipEnqueue: true },
  )

  await applyL2AutoAction(client, {
    ownerId,
    signalId: signal.id,
    actionClass: 'shopping_branch_swap',
    riskLevel: 'low',
    title: 'Đã tự đổi giỏ Brownie sang Abby Quận 1 (tiết kiệm 25.000đ)',
    summary:
      'Chi nhánh Abby Quận 1 vừa nhập lại Set brownie mini với giá tốt hơn và đủ 100% nguyên liệu (320.000đ thay vì 345.000đ). Bạn có thể hoàn tác trong 24 giờ.',
    whyNow: 'Phát hiện tồn kho vừa về hàng tại chi nhánh gần hơn và rẻ hơn 25.000đ.',
    sourceLabel: 'Mô phỏng',
    targetRoute: '/mua-sam',
    forwardPayload: {
      domain: 'shopping',
      signalType: 'shopping.restock_detected',
      nextBranch: 'Abby Quận 1',
      nextTotalVnd: 320_000,
      savedVnd: 25_000,
    },
    undoPayload: {
      previousBranch: 'Abby Quận 3',
      previousTotalVnd: 345_000,
    },
  })

  await createPreparedAction(client, {
    ownerId,
    signalId: signal.id,
    actionClass: 'shopping_branch_swap',
    tier: 'L1',
    riskLevel: 'low',
    title: 'Chốt danh sách nguyên liệu Brownie tại Abby Quận 1',
    summary:
      'Giỏ 320.000đ nằm gọn trong ngân sách khả dụng 1.700.000đ. Mở Canvas Mua sắm để xem chi tiết từng món hoặc thanh toán thử.',
    whyNow: 'Đủ hàng toàn bộ nguyên liệu và đã kiểm tra an toàn dòng tiền.',
    sourceLabel: 'Mô phỏng',
    targetRoute: '/mua-sam',
    forwardPayload: {
      domain: 'shopping',
      signalType: 'shopping.ready_to_review',
      branch: 'Abby Quận 1',
      totalVnd: 320_000,
    },
  })
}

async function seedHitlCalendar(client: PoolClient, ownerId: string) {
  const now = Date.now()
  const meetingId = randomUUID()
  const partnerApptId = randomUUID()
  const meetingStart = new Date(now - 20 * 60_000).toISOString()
  const meetingEnd = new Date(now + 40 * 60_000).toISOString()
  const partnerStart = new Date(now + 110 * 60_000).toISOString()
  const partnerEnd = new Date(now + 170 * 60_000).toISOString()
  const partnerReminder = new Date(now + 65 * 60_000).toISOString()

  if (isUuid(ownerId)) {
    await client.query(
      `INSERT INTO appointment_cases
         (id, recipient, source, event_ref, event, version, plan, remind_enabled, reminder_at)
       VALUES
         ($1::uuid, $3::uuid, 'sample', 'demo-active-meeting', $4::jsonb, 1, '{}'::jsonb, false, NULL),
         ($2::uuid, $3::uuid, 'sample', 'demo-rain-partner', $5::jsonb, 1, $6::jsonb, true, $7::timestamptz)
       ON CONFLICT (recipient, source, event_ref) DO UPDATE SET
         event = EXCLUDED.event, plan = EXCLUDED.plan, reminder_at = EXCLUDED.reminder_at, updated_at = now()`,
      [
        meetingId,
        partnerApptId,
        ownerId,
        JSON.stringify({
          title: 'Họp đồng bộ Sprint Q4',
          status: 'online',
          startAt: meetingStart,
          endAt: meetingEnd,
          location: 'Google Meet',
        }),
        JSON.stringify({
          title: 'Gặp đối tác tại Nhà Văn hóa Thanh Niên',
          status: 'in-person',
          startAt: partnerStart,
          endAt: partnerEnd,
          location: 'Nhà Văn hóa Thanh Niên, Quận 1, TP.HCM',
        }),
        JSON.stringify({ departureBufferMinutes: 10, rainProbability: 85 }),
        partnerReminder,
      ],
    )
  }

  await client.query(
    `INSERT INTO autonomy_policies (owner_id, action_class, mode, quiet_hours, updated_at)
     VALUES ($1, 'appointment_rain_buffer', 'auto_with_undo', $2::jsonb, now())
     ON CONFLICT (owner_id, action_class) DO UPDATE SET
       mode = 'auto_with_undo', quiet_hours = EXCLUDED.quiet_hours, updated_at = now()`,
    [
      ownerId,
      JSON.stringify({ enabled: false, start: '22:00', end: '07:00', tz: 'Asia/Ho_Chi_Minh' }),
    ],
  )

  // Contextual Quiet Hours proof: low-priority notice deferred because a meeting is active right now.
  await evaluateAttentionGate(client, ownerId, {
    signalType: 'shopping.promo_digest',
    domain: 'shopping',
    severity: 'calm',
    title: 'Gợi ý nguyên liệu cuối tuần',
    skipNotify: true,
  })

  // Restore default enabled quiet hours so UI shows standard 22:00-07:00 schedule.
  await client.query(
    `UPDATE autonomy_policies
     SET quiet_hours = $2::jsonb, updated_at = now()
     WHERE owner_id = $1 AND action_class = 'appointment_rain_buffer'`,
    [
      ownerId,
      JSON.stringify({ enabled: true, start: '22:00', end: '07:00', tz: 'Asia/Ho_Chi_Minh' }),
    ],
  )

  // Urgent safety breakthrough during active meeting.
  const { signal } = await emitLifeSignal(
    client,
    {
      ownerId,
      domain: 'personal',
      signalType: 'calendar.rain_risk',
      entityId: partnerApptId,
      severity: 'urgent',
      dedupeKey: `demo:hitl-calendar:rain:${Date.now()}`,
      payload: {
        caseId: partnerApptId,
        eventTitle: 'Gặp đối tác tại Nhà Văn hóa Thanh Niên',
        rainLikely: true,
        rainProbability: 85,
        bufferMinutes: 15,
        previousBufferMinutes: 10,
        externalCalendarWriteRequired: true,
        proposedStartAt: new Date(now + 125 * 60_000).toISOString(),
      },
    },
    { skipEnqueue: true },
  )

  await evaluateAttentionGate(client, ownerId, {
    signalId: signal.id,
    signalType: 'calendar.rain_risk',
    domain: 'personal',
    severity: 'urgent',
    urgentBreakthrough: true,
    title: 'Mưa lớn 85% trước giờ gặp đối tác — cần xuất phát sớm',
    skipNotify: true,
  })

  await runCalendarCommuteRainCascade(client, ownerId, signal)
}

async function seedAdaptiveMemory(client: PoolClient, ownerId: string) {
  const watchId = randomUUID()
  const workshopStart = new Date(Date.now() + 3 * 86_400_000)
  const workshopEnd = new Date(workshopStart.getTime() + 2 * 3_600_000)

  if (isUuid(ownerId)) {
    await client.query(
      `UPDATE app_accounts SET ai_memory_enabled = true
       WHERE id = $1::uuid AND email = $2`,
      [ownerId, DEMO_ACCOUNT_EMAIL],
    )

    await client.query(
      `INSERT INTO agent_conversational_memories (owner_id, field, version, value, evidence)
       VALUES
         ($1::uuid, 'workshop.interests', 1, 'Làm bánh ngọt & Sourdough thủ công', $2::jsonb),
         ($1::uuid, 'workshop.budget', 1, 'Dưới 500.000đ mỗi buổi', $2::jsonb)
       ON CONFLICT (owner_id, field, version) DO UPDATE SET
         value = EXCLUDED.value, deleted_at = NULL`,
      [ownerId, JSON.stringify({ source: 'demo-seed', confidence: 'high' })],
    )

    await client.query(
      `INSERT INTO workshop_watches
         (id, recipient, event_slug, event_name, event_location, starts_at, ends_at, amount_vnd, state, last_reason)
       VALUES ($1::uuid, $2::uuid, 'papa-tart-workshop', 'Workshop Tart Trứng & Bơ Pháp',
               'Nhà Văn hóa Thanh Niên, Quận 1, TP.HCM', $3, $4, 420000, 'suggested', 'Khớp sở thích làm bánh')
       ON CONFLICT (recipient, event_slug) DO UPDATE SET
         event_name = EXCLUDED.event_name, amount_vnd = EXCLUDED.amount_vnd, state = 'suggested', updated_at = now()`,
      [watchId, ownerId, workshopStart.toISOString(), workshopEnd.toISOString()],
    )
  }

  const { signal } = await emitLifeSignal(
    client,
    {
      ownerId,
      domain: 'memory',
      signalType: 'memory.preference_updated',
      entityId: watchId,
      severity: 'attention',
      dedupeKey: `demo:adaptive-memory:pref:${Date.now()}`,
      payload: {
        preferenceValue: 'Làm bánh ngọt & Sourdough thủ công (dưới 500.000đ)',
        matchedWorkshopName: 'Workshop Tart Trứng & Bơ Pháp',
        matchedWorkshopPriceVnd: 420_000,
        watchId,
      },
    },
    { skipEnqueue: true },
  )

  await runMemoryCascade(client, ownerId, signal)

  // Seed Earned Autonomy promotion offer (3 consecutive unedited L1 approvals).
  await client.query(
    `INSERT INTO autonomy_policies
       (owner_id, action_class, mode, consecutive_approved, consecutive_reverted, promotion_offered_at, updated_at)
     VALUES ($1, 'memory_derived_match', 'prepare', 3, 0, now(), now())
     ON CONFLICT (owner_id, action_class) DO UPDATE SET
       mode = 'prepare',
       consecutive_approved = 3,
       consecutive_reverted = 0,
       promotion_offered_at = now(),
       updated_at = now()`,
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
    return {
      ok: true,
      demoMode: true,
      account: { ...account, id: sandboxOwnerId },
    }
  })

  app.post('/api/demo/reset', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'demo-unavailable' })
    const resolved = await resolveIsolatedDemoOwner(pool, options, request, reply)
    if (!resolved.ok) {
      return reply.code(resolved.status).send({ code: resolved.code })
    }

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

    return { ok: true, ownerId: resolved.ownerId, briefing }
  })

  app.post('/api/demo/scenarios/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pool) return reply.code(503).send({ code: 'demo-unavailable' })
    const params = request.params as { id?: string }
    const parsedScenario = DemoScenarioIdSchema.safeParse(params.id)
    if (!parsedScenario.success) {
      return reply
        .code(400)
        .send({ code: 'unknown-demo-scenario', error: 'Kịch bản Demo không hợp lệ.' })
    }
    const resolved = await resolveIsolatedDemoOwner(pool, options, request, reply)
    if (!resolved.ok) {
      return reply.code(resolved.status).send({ code: resolved.code })
    }

    const scenarioId = parsedScenario.data
    const briefing: ProactiveBriefing = await transaction(pool, async (client: PoolClient) => {
      await wipeSandboxOwnerData(client, resolved.ownerId)
      if (scenarioId === 'proactive-triage') {
        await seedProactiveTriage(client, resolved.ownerId)
      } else if (scenarioId === 'genui-shopping') {
        await seedGenuiShopping(client, resolved.ownerId)
      } else if (scenarioId === 'hitl-calendar') {
        await seedHitlCalendar(client, resolved.ownerId)
      } else if (scenarioId === 'adaptive-memory') {
        await seedAdaptiveMemory(client, resolved.ownerId)
      }
      const nextBriefing = await synthesizeBriefing(client, resolved.ownerId)
      await notifyOwnerEvent(client, resolved.ownerId, 'demo', {
        ambientState: nextBriefing.ambientState,
        summary: nextBriefing.summary,
        payload: { scenario: scenarioId, pendingDecisions: nextBriefing.pulse.pendingDecisions },
      })
      await notifyOwnerEvent(client, resolved.ownerId, 'briefing', {
        ambientState: nextBriefing.ambientState,
        summary: nextBriefing.summary,
        payload: { scenario: scenarioId, pendingDecisions: nextBriefing.pulse.pendingDecisions },
      })
      return nextBriefing
    })

    const meta = DEMO_SCENARIOS.find((item) => item.id === scenarioId)
    return {
      ok: true,
      scenario: scenarioId,
      targetRoute: meta?.targetRoute ?? '/',
      ownerId: resolved.ownerId,
      briefing,
    }
  })
}
