import { randomUUID } from 'node:crypto'
import { tool } from 'ai'
import type { Pool } from 'pg'
import type { PgBoss } from 'pg-boss'
import { z } from 'zod'
import { GenerativeWidgetSchema, type GenerativeWidget } from '../../../../shared/generative-ui.ts'
import { redactSecrets } from '../../byok/crypto.ts'
import { computeExpenseSummary, logExpenseEntry } from '../../expenses/service.ts'
import { executeMcpTool } from '../../mcp-hub/client.ts'
import { rankMcpTools } from '../../mcp-hub/discovery.ts'
import { loadOwnerCachedTools } from '../../mcp-hub/routes.ts'
import { createPreparedAction } from '../../proactive/autonomy.ts'
import {
  createGoal,
  deleteGoal,
  evaluateGoalById,
  listGoals,
  updateGoal,
} from '../../proactive/goals.ts'
import { TASK_MEMORY_FIELDS, type TaskMemoryField } from '../adaptive/task-memory.ts'
import type { createAdaptiveRepository } from '../memory/adaptive-repository.ts'
import { listUpcomingDeadlines } from '../../study/service.ts'
import { runWatcherById } from '../../proactive/watchers.ts'

const MEMORY_SECRET_PATTERN =
  /(?:(?<![A-Za-z0-9])(?:sk-(?:proj-|or-v1-|ant-)?[A-Za-z0-9_-]{8,}|sk_(?:live|test)_[A-Za-z0-9]{10,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AQ\.[A-Za-z0-9._-]{10,}|gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|AIza[0-9A-Za-z_-]{10,}|\d{8,}:[A-Za-z0-9_-]{30,})|\b(?:bearer\s+\S{8,}|(?:api_?key|token|secret|passcode|otp|m[ãa]\s*x[áa]c\s*(?:minh|nh[ậa]n)|password|m[ậa]t\s*kh[ẩa]u|cccd|cmnd|private\s*key|s[ốo]\s*t[àa]i\s*kho[ảa]n|stk)\b))/i

export type CoreToolsContext = {
  pool: Pool | null
  boss?: PgBoss | null
  ownerId: string
  signal: AbortSignal
  emitWidget: (widget: GenerativeWidget) => void
  adaptiveRepo?: ReturnType<typeof createAdaptiveRepository>
  appointments?: {
    listUpcoming?: (ownerId: string) => Promise<unknown[]>
  }
}

function summarizeArgsPreview(
  args: Record<string, unknown>,
): Array<{ label: string; value: string }> {
  return Object.entries(args)
    .slice(0, 8)
    .map(([label, val]) => ({
      label: label.slice(0, 80),
      value: redactSecrets(typeof val === 'string' ? val : JSON.stringify(val ?? null), []).slice(
        0,
        240,
      ),
    }))
}

export function createUnifiedCoreTools(ctx: CoreToolsContext) {
  const { pool, ownerId, signal, emitWidget } = ctx

  return {
    calendar_read: tool({
      description: 'Read upcoming personal appointments and calendar events stored for this user.',
      inputSchema: z.object({
        limit: z.number().int().min(1).max(12).default(8),
      }),
      execute: async ({ limit }) => {
        if (!pool) return { ok: false, error: 'Database unavailable' }
        if (!/^[0-9a-f-]{36}$/i.test(ownerId)) {
          return { ok: true, events: [], note: 'Guest session has no linked Google Calendar.' }
        }
        const { rows } = await pool.query<{
          id: string
          event: Record<string, unknown>
          source: string
        }>(
          `SELECT id, event, source FROM appointment_cases
           WHERE recipient = $1::uuid
           ORDER BY updated_at DESC
           LIMIT $2`,
          [ownerId, limit],
        )
        const events = rows.map((r) => ({
          id: r.id,
          source: r.source,
          title: String(r.event?.title ?? 'Cuộc hẹn'),
          status: String(r.event?.status ?? 'missing-location'),
          startAt: typeof r.event?.startAt === 'string' ? r.event.startAt : null,
          endAt: typeof r.event?.endAt === 'string' ? r.event.endAt : null,
          location: typeof r.event?.location === 'string' ? r.event.location : null,
        }))
        emitWidget({
          id: `cal-overview-${randomUUID().slice(0, 8)}`,
          type: 'generic.timeline',
          domain: 'personal',
          source: 'live',
          sourceDetail: 'Lịch PAPA',
          version: 1,
          title: 'Lịch sắp tới của bạn',
          data: {
            rangeLabel: `${events.length} sự kiện gần nhất`,
            entries: events.map((ev) => ({
              id: ev.id,
              timeLabel: ev.startAt
                ? new Date(ev.startAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
                : 'Chưa rõ giờ',
              title: ev.title,
              subtitle: ev.location ?? undefined,
              tag: ev.source === 'google' ? 'Google' : 'PAPA',
              tone: ev.status === 'cancelled' ? 'danger' : 'neutral',
            })),
          },
          hitlActions: [],
        })
        return { ok: true, count: events.length, events }
      },
    }),

    calendar_propose_write: tool({
      description:
        'Propose creating or updating an external calendar event. Hard-locked at L3: never writes directly, always emits an inline HITL confirmation card.',
      inputSchema: z.object({
        caseId: z.string().uuid().optional(),
        title: z.string().trim().min(1).max(200),
        startAt: z.string().datetime({ offset: true }),
        endAt: z.string().datetime({ offset: true }),
        location: z.string().trim().max(240).default(''),
        reason: z.string().trim().max(240).default('Đề xuất từ trợ lý PAPA'),
      }),
      execute: async ({ caseId, title, startAt, endAt, location, reason }) => {
        if (!pool) return { ok: false, error: 'Database unavailable' }
        const startMs = Date.parse(startAt)
        const endMs = Date.parse(endAt)
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
          return {
            ok: false,
            code: 'invalid-time-range',
            error: 'Thời gian kết thúc (endAt) phải lớn hơn thời gian bắt đầu (startAt).',
          }
        }
        let expectedVersion: number | null = null
        if (caseId && /^[0-9a-f-]{36}$/i.test(ownerId)) {
          const {
            rows: [existingCase],
          } = await pool.query<{ version: number }>(
            'SELECT version FROM appointment_cases WHERE id = $1::uuid AND recipient = $2::uuid',
            [caseId, ownerId],
          )
          if (!existingCase) {
            return {
              ok: false,
              code: 'calendar-event-not-found',
              error: 'Không tìm thấy cuộc hẹn cần cập nhật.',
            }
          }
          expectedVersion = existingCase.version
        }
        const safeReason = redactSecrets(reason, [])
        const action = await createPreparedAction(pool, {
          ownerId,
          actionClass: 'calendar_external_write',
          tier: 'L3',
          riskLevel: 'high',
          title: `Ghi lịch cục bộ (PAPA): ${title}`,
          summary: safeReason,
          whyNow:
            'Đề xuất ghi/sửa lịch trên Lịch PAPA cục bộ (chưa ghi trực tiếp Google Calendar API) và luôn khóa cứng L3.',
          sourceLabel: 'Lịch PAPA',
          targetRoute: '/ca-nhan',
          forwardPayload: {
            domain: 'personal',
            ...(caseId ? { caseId } : {}),
            ...(expectedVersion !== null ? { expectedVersion } : {}),
            eventTitle: title,
            proposedStartAt: startAt,
            proposedEndAt: endAt,
            location,
          },
        })
        emitWidget({
          id: `cal-confirm-${action.id.slice(0, 8)}`,
          type: 'generic.action_confirm',
          domain: 'personal',
          source: 'live',
          sourceDetail: 'Lịch PAPA · Khóa an toàn L3',
          version: 1,
          title: `Xác nhận ghi lịch cục bộ: ${title}`,
          data: {
            actionId: action.id,
            serviceName: 'Lịch PAPA',
            toolName: 'calendar_external_write',
            tier: 'L3',
            riskReason:
              'Thao tác cập nhật lịch luôn khóa cứng L3. Hiện chỉ ghi vào Lịch PAPA cục bộ (không đẩy trực tiếp sang Google Calendar).',
            previewFields: [
              { label: 'Tiêu đề', value: title },
              {
                label: 'Bắt đầu',
                value: new Date(startAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
              },
              {
                label: 'Kết thúc',
                value: new Date(endAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
              },
              ...(location ? [{ label: 'Địa điểm', value: location }] : []),
            ],
          },
          hitlActions: [],
        })
        return { ok: true, status: 'pending_l3_confirmation', actionId: action.id }
      },
    }),

    expenses_summary: tool({
      description:
        'Read the user real monthly expenses, income, budget limit utilization, and upcoming recurring bills.',
      inputSchema: z.object({
        monthKey: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
          .optional(),
      }),
      execute: async ({ monthKey }) => {
        if (!pool) return { ok: false, error: 'Database unavailable' }
        const summary = await computeExpenseSummary(pool, ownerId, monthKey)
        const tone =
          summary.budgetUtilizationPct === null
            ? 'neutral'
            : summary.budgetUtilizationPct >= 100
              ? 'danger'
              : summary.budgetUtilizationPct >= 80
                ? 'warn'
                : 'good'
        emitWidget({
          id: `exp-summary-${randomUUID().slice(0, 8)}`,
          type: 'generic.kv_card',
          domain: 'finance',
          source: 'live',
          sourceDetail: 'Sổ chi tiêu thực',
          version: 1,
          title: `Tổng quan chi tiêu · ${summary.monthKey}`,
          data: {
            metrics: [
              {
                label: 'Đã chi',
                value: `${summary.expenseVnd.toLocaleString('vi-VN')}đ`,
                mono: true,
                tone,
              },
              {
                label: 'Thu nhập',
                value: `${summary.incomeVnd.toLocaleString('vi-VN')}đ`,
                mono: true,
                tone: 'good',
              },
              {
                label: 'Hóa đơn 14 ngày',
                value: `${summary.upcomingBillsTotalVnd.toLocaleString('vi-VN')}đ`,
                mono: true,
                tone: summary.upcomingBills.length > 0 ? 'warn' : 'neutral',
              },
              ...(summary.budgetUtilizationPct !== null
                ? [
                    {
                      label: 'Dùng ngân sách',
                      value: `${summary.budgetUtilizationPct}%`,
                      mono: true,
                      tone: tone as 'neutral' | 'good' | 'warn' | 'danger',
                    },
                  ]
                : []),
            ],
            notes:
              summary.upcomingBills.length > 0
                ? `Hóa đơn gần nhất: ${summary.upcomingBills[0].label} (${summary.upcomingBills[0].nextDueDate}).`
                : undefined,
          },
          hitlActions: [],
        })
        return { ok: true, summary }
      },
    }),

    expenses_log: tool({
      description: 'Log a real expense or income entry into the user personal expense ledger.',
      inputSchema: z.object({
        amountVnd: z.number().int().positive().safe(),
        kind: z.enum(['expense', 'income']).default('expense'),
        category: z.string().trim().min(1).max(60),
        note: z.string().trim().max(240).default(''),
      }),
      execute: async (input) => {
        if (!pool) return { ok: false, error: 'Database unavailable' }
        const logged = await logExpenseEntry(
          pool,
          ownerId,
          { ...input, source: 'agent' },
          { boss: ctx.boss ?? null },
        )
        return { ok: true, ...logged }
      },
    }),

    study_list_deadlines: tool({
      description:
        'List upcoming study assignments and deadlines synced from Moodle / Courses UIT .ics feeds.',
      inputSchema: z.object({
        limit: z.number().int().min(1).max(20).default(10),
      }),
      execute: async ({ limit }) => {
        if (!pool) return { ok: false, error: 'Database unavailable' }
        const deadlines = await listUpcomingDeadlines(pool, ownerId, { limit })
        if (deadlines.length > 0) {
          emitWidget({
            id: `study-list-${randomUUID().slice(0, 8)}`,
            type: 'generic.checklist',
            domain: 'study',
            source: 'live',
            sourceDetail: 'Lịch học .ics',
            version: 1,
            title: 'Deadline học tập sắp tới',
            data: {
              summary: `${deadlines.length} mục đang mở`,
              items: deadlines.slice(0, 12).map((d) => {
                const hours = (Date.parse(d.dueAt) - Date.now()) / 3_600_000
                return {
                  id: d.id,
                  title: d.title,
                  subtitle: d.courseName,
                  meta: new Date(d.dueAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
                  badge: hours <= 6 ? 'Gấp' : hours <= 48 ? '48h' : undefined,
                  checked: d.status === 'completed',
                  urgency: hours <= 6 ? 'urgent' : hours <= 48 ? 'attention' : 'calm',
                }
              }),
            },
            hitlActions: [],
          })
        }
        return { ok: true, count: deadlines.length, deadlines }
      },
    }),

    zalo_draft_message: tool({
      description:
        'Draft a clean Vietnamese/English message for Zalo/Telegram/Email with a 1-click Copy card. Never sends automatically.',
      inputSchema: z.object({
        recipientLabel: z.string().trim().min(1).max(100),
        subject: z.string().trim().max(120).optional(),
        draftText: z.string().trim().min(1).max(2000),
      }),
      execute: async ({ recipientLabel, subject, draftText }) => {
        emitWidget({
          id: `draft-${randomUUID().slice(0, 8)}`,
          type: 'generic.media_card',
          domain: 'personal',
          source: 'live',
          sourceDetail: 'Zalo Draft Helper',
          version: 1,
          title: subject
            ? `Bản nháp gửi ${recipientLabel}: ${subject}`
            : `Bản nháp gửi ${recipientLabel}`,
          data: {
            kind: 'draft',
            title: recipientLabel,
            subtitle: 'Bản nháp sẵn sàng — bấm Sao chép để gửi an toàn qua Zalo/Telegram',
            body: draftText,
            copyText: draftText,
            meta: 'Zero-risk · Không tự động gửi tin nhắn',
          },
          hitlActions: [],
        })
        return {
          ok: true,
          note: 'Draft displayed with 1-click Copy. If user wants direct send via a self-installed local Zalo MCP, discover that server tool and invoke_mcp_tool (will require L3 HITL confirmation).',
        }
      },
    }),

    watcher_list: tool({
      description: 'List the user custom proactive watchers and their latest run summaries.',
      inputSchema: z.object({}),
      execute: async () => {
        if (!pool) return { ok: false, error: 'Database unavailable' }
        const { rows } = await pool.query<{
          id: string
          name: string
          source_kind: string
          interval_minutes: number
          enabled: boolean
          last_summary: string | null
        }>(
          'SELECT id, name, source_kind, interval_minutes, enabled, last_summary FROM proactive_watchers WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 20',
          [ownerId],
        )
        return { ok: true, watchers: rows }
      },
    }),

    watcher_create: tool({
      description: 'Create a recurring proactive watcher over study_ics, expenses, or calendar.',
      inputSchema: z.object({
        name: z.string().trim().min(1).max(120),
        sourceKind: z.enum(['study_ics', 'expenses', 'calendar']),
        intervalMinutes: z.number().int().min(15).max(1440).default(60),
        conditionSpec: z.record(z.unknown()).default({}),
      }),
      execute: async ({ name, sourceKind, intervalMinutes, conditionSpec }) => {
        if (!pool) return { ok: false, error: 'Database unavailable' }
        const {
          rows: [created],
        } = await pool.query<{ id: string }>(
          `INSERT INTO proactive_watchers (owner_id, name, source_kind, interval_minutes, condition_spec, tier, enabled)
           VALUES ($1, $2, $3, $4, $5::jsonb, 'L1', true)
           RETURNING id`,
          [ownerId, name, sourceKind, intervalMinutes, JSON.stringify(conditionSpec)],
        )
        const ran = await runWatcherById(pool, ownerId, created.id, {
          boss: ctx.boss ?? null,
        }).catch(() => null)
        return { ok: true, watcherId: created.id, initialRun: ran }
      },
    }),

    goal_manage: tool({
      description:
        'List, create, update (pause/resume/complete/reschedule), or delete persistent standing goals that drive PAPA v3 proactive triage.',
      inputSchema: z.object({
        action: z.enum(['list', 'create', 'update', 'delete']),
        goalId: z.string().uuid().optional(),
        title: z.string().trim().min(1).max(160).optional(),
        description: z.string().trim().max(1000).optional(),
        domain: z
          .enum(['finance', 'personal', 'study', 'mcp', 'os', 'memory', 'system'])
          .optional(),
        priority: z.enum(['low', 'medium', 'high']).optional(),
        status: z.enum(['active', 'paused', 'completed']).optional(),
        linkedSources: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
        nextCheckAt: z.string().datetime({ offset: true }).nullable().optional(),
        contextNotes: z.string().max(2000).optional(),
      }),
      execute: async (args) => {
        if (!pool) return { ok: false, error: 'Database unavailable' }
        if (args.action === 'list') {
          const goals = await listGoals(pool, ownerId)
          if (goals.length > 0) {
            emitWidget({
              id: `goals-${randomUUID().slice(0, 8)}`,
              type: 'generic.checklist',
              domain: 'system',
              source: 'live',
              sourceDetail: 'Standing Goals',
              version: 1,
              title: 'Mục tiêu thường trực đang theo dõi',
              data: {
                summary: `${goals.filter((g) => g.status === 'active').length} mục tiêu đang hoạt động`,
                items: goals.slice(0, 8).map((g) => ({
                  id: g.id,
                  title: g.title,
                  subtitle: g.lastReason ?? g.description,
                  meta: g.lastDecision ?? g.status,
                  badge: g.priority === 'high' ? 'Cao' : undefined,
                  checked: g.status === 'completed',
                  urgency: g.priority === 'high' ? 'attention' : 'calm',
                })),
              },
              hitlActions: [],
            })
          }
          return { ok: true, count: goals.length, goals }
        }
        if (args.action === 'create') {
          if (!args.title) return { ok: false, error: 'title is required for create' }
          const goal = await createGoal(pool, ownerId, {
            title: args.title,
            description: args.description ?? '',
            domain: args.domain ?? 'personal',
            priority: args.priority ?? 'medium',
            linkedSources: args.linkedSources ?? [],
            nextCheckAt: args.nextCheckAt ?? null,
            contextNotes: args.contextNotes ?? '',
          })
          return { ok: true, goal }
        }
        if (!args.goalId) return { ok: false, error: 'goalId is required' }
        if (args.action === 'update') {
          const updated = await updateGoal(pool, ownerId, args.goalId, {
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(args.description !== undefined ? { description: args.description } : {}),
            ...(args.domain !== undefined ? { domain: args.domain } : {}),
            ...(args.priority !== undefined ? { priority: args.priority } : {}),
            ...(args.status !== undefined ? { status: args.status } : {}),
            ...(args.linkedSources !== undefined ? { linkedSources: args.linkedSources } : {}),
            ...(args.nextCheckAt !== undefined ? { nextCheckAt: args.nextCheckAt } : {}),
            ...(args.contextNotes !== undefined ? { contextNotes: args.contextNotes } : {}),
          })
          if (!updated) return { ok: false, error: 'Goal not found' }
          return { ok: true, goal: updated }
        }
        const deleted = await deleteGoal(pool, ownerId, args.goalId)
        return { ok: deleted, deleted }
      },
    }),

    triage_run_now: tool({
      description:
        'Run the PAPA v3 cross-source evidence synthesizer and worth_acting_on() triage judge immediately for one goal or all active standing goals.',
      inputSchema: z.object({
        goalId: z.string().uuid().optional(),
        force: z.boolean().default(true),
      }),
      execute: async ({ goalId, force }) => {
        if (!pool) return { ok: false, error: 'Database unavailable' }
        if (goalId) {
          const outcome = await evaluateGoalById(pool, ownerId, goalId, {
            force,
            boss: ctx.boss ?? null,
          })
          if (!outcome) return { ok: false, error: 'Goal not found' }
          return {
            ok: true,
            evaluated: 1,
            results: [
              {
                goalId: outcome.goal.id,
                title: outcome.goal.title,
                decision: outcome.decision.decision,
                reason: outcome.decision.reason,
                actionId: outcome.action?.id ?? null,
                waitUntilIso: outcome.decision.waitUntilIso ?? null,
                skippedStage0: outcome.skippedStage0,
              },
            ],
          }
        }
        const goals = (await listGoals(pool, ownerId))
          .filter((g) => g.status === 'active')
          .slice(0, 5)
        const results = []
        for (const g of goals) {
          const outcome = await evaluateGoalById(pool, ownerId, g.id, {
            force,
            boss: ctx.boss ?? null,
          })
          if (outcome) {
            results.push({
              goalId: outcome.goal.id,
              title: outcome.goal.title,
              decision: outcome.decision.decision,
              reason: outcome.decision.reason,
              actionId: outcome.action?.id ?? null,
              waitUntilIso: outcome.decision.waitUntilIso ?? null,
              skippedStage0: outcome.skippedStage0,
            })
          }
        }
        return { ok: true, evaluated: results.length, results }
      },
    }),

    discover_mcp_tools: tool({
      description:
        'Lazily search the user connected MCP servers (Spotify, Moodle, Obsidian, GitHub, Firefly III, Actual Budget, Screenpipe, ActivityWatch, Local OS Companion, Zalo local stdio, etc.) for relevant tools before calling invoke_mcp_tool.',
      inputSchema: z.object({
        query: z.string().trim().min(1).max(200),
        limit: z.number().int().min(1).max(10).default(6),
      }),
      execute: async ({ query, limit }) => {
        if (!pool) return { ok: true, tools: [] }
        const cached = await loadOwnerCachedTools(pool, ownerId, { onlyEnabledServers: true })
        const matches = rankMcpTools(cached, query, limit)
        return {
          ok: true,
          totalCachedTools: cached.length,
          matches: matches.map((m) => ({
            serverId: m.serverId,
            serverName: m.serverName,
            serverSlug: m.serverSlug,
            toolName: m.toolName,
            description: m.description,
            defaultTier: m.defaultTier,
            hardLockedL3: m.hardLockedL3,
            inputSchema: m.inputSchema,
            score: m.score,
          })),
        }
      },
    }),

    invoke_mcp_tool: tool({
      description:
        'Call a tool discovered via discover_mcp_tools. Read-only (L0) tools execute immediately; L1 and L3 tools (send, delete, pay, exec, write, open_target) ALWAYS queue a HITL confirmation card and never auto-execute.',
      inputSchema: z.object({
        serverId: z.string().uuid(),
        toolName: z.string().trim().min(1).max(160),
        arguments: z.record(z.unknown()).default({}),
        reason: z.string().trim().max(240).default('Thực thi qua trợ lý PAPA'),
      }),
      execute: async ({ serverId, toolName, arguments: args, reason }) => {
        if (!pool) return { ok: false, error: 'Database unavailable' }
        const cached = await loadOwnerCachedTools(pool, ownerId, { onlyEnabledServers: true })
        const meta = cached.find((t) => t.serverId === serverId && t.toolName === toolName)
        if (!meta) {
          return {
            ok: false,
            error: 'Tool not found in enabled MCP cache. Run discover_mcp_tools first.',
          }
        }
        if (meta.policyMode === 'disabled') {
          return { ok: false, error: `Tool "${toolName}" is disabled by user policy.` }
        }

        const requiresConfirm =
          meta.hardLockedL3 ||
          meta.defaultTier === 'L3' ||
          meta.defaultTier === 'L1' ||
          meta.policyMode === 'prepare'

        if (
          requiresConfirm &&
          !(meta.defaultTier === 'L0' && meta.policyMode === 'auto_with_undo')
        ) {
          const isL3 = meta.hardLockedL3 || meta.defaultTier === 'L3'
          const actionClass = isL3
            ? `mcp_l3:${meta.serverSlug}:${meta.toolName}`.slice(0, 118)
            : 'mcp_l1_action'
          const previewFields = summarizeArgsPreview(args)
          const redactedArgumentsJson = redactSecrets(JSON.stringify(args, null, 2), []).slice(
            0,
            3800,
          )
          const safeReason = redactSecrets(reason, [])
          const action = await createPreparedAction(pool, {
            ownerId,
            actionClass,
            tier: isL3 ? 'L3' : 'L1',
            riskLevel: isL3 ? 'high' : 'medium',
            title: `${meta.serverName}: ${meta.toolName}`,
            summary: safeReason,
            whyNow: isL3
              ? 'Công cụ MCP tác động bên ngoài / rủi ro cao — khóa cứng L3.'
              : 'Công cụ MCP thay đổi trạng thái — chờ bạn duyệt (L1).',
            sourceLabel: 'MCP',
            targetRoute: '/ket-noi',
            forwardPayload: {
              domain: meta.serverSlug === 'papa-os-companion' ? 'os' : 'mcp',
              serverId,
              serverName: meta.serverName,
              toolName,
              arguments: args,
              argumentsPreview: previewFields,
              argumentsJson: redactedArgumentsJson,
            },
          })
          emitWidget({
            id: `mcp-confirm-${action.id.slice(0, 8)}`,
            type: 'generic.action_confirm',
            domain: meta.serverSlug === 'papa-os-companion' ? 'os' : 'mcp',
            source: 'live',
            sourceDetail: meta.serverName,
            version: 1,
            title: `Xác nhận ${meta.toolName}`,
            data: {
              actionId: action.id,
              serviceName: meta.serverName,
              toolName: meta.toolName,
              tier: isL3 ? 'L3' : 'L1',
              riskReason: isL3
                ? 'Hành động này được khóa cứng mức L3 và chỉ chạy khi bạn xác nhận trực tiếp.'
                : 'Hành động này thay đổi dữ liệu và cần bạn duyệt trước khi chạy.',
              previewFields,
              argumentsJson: redactedArgumentsJson,
            },
            hitlActions: [],
          })
          return {
            ok: true,
            status: isL3 ? 'pending_l3_confirmation' : 'pending_l1_confirmation',
            actionId: action.id,
          }
        }

        const result = await executeMcpTool(pool, ownerId, serverId, toolName, args, signal)
        return { ok: !result.isError, server: meta.serverName, toolName, result: result.content }
      },
    }),

    render_widget: tool({
      description:
        'Render a structured PA1 card in the chat stream using generic.kv_card, generic.table, generic.checklist, generic.timeline, or generic.media_card.',
      inputSchema: z.object({
        widget: z.record(z.unknown()),
      }),
      execute: async ({ widget }) => {
        const parsed = GenerativeWidgetSchema.safeParse({
          ...widget,
          id: typeof widget.id === 'string' ? widget.id : `gen-${randomUUID().slice(0, 8)}`,
          version: typeof widget.version === 'number' ? widget.version : 1,
          hitlActions: Array.isArray(widget.hitlActions) ? widget.hitlActions : [],
        })
        if (!parsed.success) {
          return {
            ok: false,
            error: parsed.error.issues
              .slice(0, 3)
              .map((i) => i.message)
              .join('; '),
          }
        }
        emitWidget(parsed.data)
        return { ok: true, widgetId: parsed.data.id, type: parsed.data.type }
      },
    }),

    memory_manage: tool({
      description:
        'List, remember/update, or forget durable user preferences across conversations (transport, origin, communication_style, routine, study.focus_hours, study.courses, finance.savings_goal). Never stores secrets, OTPs, API keys, or passwords. Always respects AI Memory privacy toggle.',
      inputSchema: z.object({
        action: z.enum(['list', 'remember', 'forget']),
        field: z.enum(TASK_MEMORY_FIELDS).optional(),
        value: z.string().trim().min(1).max(160).optional(),
        quote: z.string().trim().min(1).max(240).optional(),
      }),
      execute: async ({ action, field, value, quote }) => {
        const repo = ctx.adaptiveRepo
        if (!repo) {
          return { ok: false, memoryEnabled: false, note: 'Bộ nhớ dài hạn chưa sẵn sàng.' }
        }
        const enabled = await repo.isMemoryEnabled(ownerId)
        if (!enabled) {
          return {
            ok: false,
            memoryEnabled: false,
            note: 'AI Memory đang tắt; PAPA không đọc hoặc lưu bộ nhớ dài hạn.',
          }
        }
        if (action === 'list') {
          const items = await repo.listLearnedPreferences(ownerId)
          return { ok: true, memoryEnabled: true, count: items.length, items }
        }
        if (!field) {
          return { ok: false, error: 'field is required for remember/forget' }
        }
        if (action === 'forget') {
          const removed = await repo.deleteLearnedPreference(ownerId, field)
          return { ok: true, memoryEnabled: true, field, deleted: removed.deleted }
        }
        if (!value) {
          return { ok: false, error: 'value is required for remember' }
        }
        if (MEMORY_SECRET_PATTERN.test(value) || (quote && MEMORY_SECRET_PATTERN.test(quote))) {
          return {
            ok: false,
            code: 'secret-rejected',
            error:
              'Không lưu API key, mật khẩu, mã OTP hoặc thông tin nhạy cảm vào bộ nhớ dài hạn.',
          }
        }
        const grant = await repo.readMemoryGrant(ownerId)
        if (!grant) {
          return {
            ok: false,
            memoryEnabled: false,
            note: 'AI Memory đang tắt; không thể lưu sở thích mới.',
          }
        }
        const saved = await repo.writeTaskMemory(
          {
            ownerId,
            field: field as TaskMemoryField,
            value,
            evidence: { quote: quote ?? value },
          },
          grant,
        )
        return {
          ok: true,
          memoryEnabled: true,
          field,
          value,
          saved: saved.saved,
          version: saved.version,
        }
      },
    }),
  }
}
