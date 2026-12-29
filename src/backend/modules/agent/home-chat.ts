import { randomUUID } from 'node:crypto'
import { ToolLoopAgent, stepCountIs } from 'ai'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import type { PgBoss } from 'pg-boss'
import { z } from 'zod'
import { GenerativeWidgetSchema, type GenerativeWidget } from '../../../shared/generative-ui.ts'
import { redactSecrets } from '../byok/crypto.ts'
import { ByokError, resolveModelForOwner } from '../byok/providers.ts'
import { modelFromEnvironment } from './harness/ai-provider.ts'
import { listGoals } from '../proactive/goals.ts'
import { recordLlmRpdUsage } from '../proactive/rpd-budget.ts'
import {
  createConversationRepository,
  defaultConversationId,
} from './memory/conversation-repository.ts'
import { createUnifiedCoreTools } from './tools/core-tools.ts'

const ChatInputSchema = z.object({
  id: z.string().uuid().optional(),
  message: z.string().trim().min(1).max(4000),
  conversationId: z.string().uuid().default(defaultConversationId),
  resetContext: z.boolean().optional(),
})

function buildSystemPrompt(activeGoalsSummary: string): string {
  const vnNow = new Intl.DateTimeFormat('vi-VN', {
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(new Date())

  return [
    'You are PAPA v3 — a unified, AI-native, proactive personal assistant.',
    `Current local time (Vietnam): ${vnNow} (Asia/Ho_Chi_Minh).`,
    'Reply naturally in the user language (usually concise Vietnamese, addressing yourself as "mình" and the user as "bạn").',
    'You are NOT limited to fixed scenarios: compose core tools freely (`goal_manage`, `triage_run_now`, `calendar_read`, `expenses_summary`, `study_list_deadlines`, `watcher_list`, `zalo_draft_message`, `render_widget`) and call `discover_mcp_tools` whenever the user asks about connected services (Spotify, Courses UIT / Moodle, Zalo local MCP, Telegram, Obsidian, GitHub, Firefly III, Actual Budget, Screenpipe, ActivityWatch, Local OS Companion active window / UI tree / notifications, Vikunja, Paperless-ngx, Home Assistant, SearXNG, CalDAV, or any custom MCP).',
    ...(activeGoalsSummary
      ? [`Active Standing Goals (keep in mind when answering or triaging):\n${activeGoalsSummary}`]
      : []),
    'Safety invariants (non-negotiable):',
    '- Never fabricate live data; clearly label provenance (Live / MCP / Local OS / Simulated). Explicitly mention what cannot be verified.',
    '- Never bypass L3 HITL confirmation for external writes (Google Calendar), sending messages (Zalo/Telegram/Email), payments, deletions, or OS open/exec actions. Use `calendar_propose_write`, `zalo_draft_message`, or `invoke_mcp_tool` which safely queue confirmation cards.',
    '- When displaying structured lists, deadlines, tables, budgets, or drafts, emit clean `generic.*` widgets via the tools or `render_widget`.',
  ].join('\n')
}

export function registerUnifiedHomeChat(
  app: FastifyInstance,
  resolveOwnerId: (request: FastifyRequest, reply: FastifyReply) => string,
  pool: Pool | null,
  options: {
    boss?: PgBoss | null
    appointments?: {
      listUpcoming?: (ownerId: string) => Promise<unknown[]>
    }
  } = {},
) {
  const conversations = createConversationRepository()

  app.get('/api/chat', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const ownerId = resolveOwnerId(request, reply)
    const rawConversationId = (request.query as { conversationId?: unknown } | undefined)
      ?.conversationId
    const parsedId = z.string().uuid().safeParse(rawConversationId)
    const conversationId = parsedId.success ? parsedId.data : defaultConversationId
    const turns = await conversations.list(pool, ownerId, conversationId)
    return { scope: ownerId, conversationId, turns }
  })

  app.get('/api/chat/conversations', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const ownerId = resolveOwnerId(request, reply)
    const items = await conversations.summaries(pool, ownerId)
    return {
      conversations: items.map((item) => ({
        conversationId: item.id,
        id: item.id,
        title: item.title,
        ...(item.lastMessage ? { lastMessage: item.lastMessage } : {}),
        turnCount: item.turnCount,
        updatedAt:
          item.updatedAt instanceof Date ? item.updatedAt.toISOString() : String(item.updatedAt),
      })),
    }
  })

  app.get('/api/chat/conversations/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const ownerId = resolveOwnerId(request, reply)
    const id = (request.params as { id?: string }).id ?? defaultConversationId
    const turns = await conversations.list(pool, ownerId, id)
    return { conversationId: id, turns }
  })

  app.delete('/api/chat/conversations/:id', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const ownerId = resolveOwnerId(request, reply)
    const id = (request.params as { id?: string }).id
    if (!id || !pool) return reply.code(200).send({ ok: true })
    await pool.query('DELETE FROM agent_chat_turns WHERE recipient = $1 AND conversation_id = $2', [
      ownerId,
      id,
    ])
    return { ok: true }
  })

  app.post('/api/chat', async (request, reply) => {
    const ownerId = resolveOwnerId(request, reply)
    const parsed = ChatInputSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ code: 'invalid-chat-input', error: 'Tin nhắn không hợp lệ.' })
    }
    const input = parsed.data
    const turnId = input.id ?? randomUUID()
    const wantsNdjson = (request.headers.accept ?? '').includes('application/x-ndjson')

    let resolved
    try {
      resolved = await resolveModelForOwner(pool, ownerId, {
        capability: 'chat',
        fallbackModelFromEnv: () => modelFromEnvironment(),
      })
    } catch (err) {
      if (err instanceof ByokError) {
        return reply.code(err.statusCode).send({ code: err.code, error: err.message })
      }
      return reply.code(422).send({
        code: 'byok-required',
        error: 'Chưa cấu hình model AI. Hãy thêm API key trong Kết nối → BYOK.',
      })
    }

    const abortController = new AbortController()
    reply.raw.on('close', () => {
      if (!reply.raw.writableEnded) abortController.abort()
    })

    const history = input.resetContext
      ? []
      : await conversations.list(pool, ownerId, input.conversationId)

    const recentMessages = history
      .slice(-10)
      .flatMap((turn) => [
        { role: 'user' as const, content: turn.message },
        ...(typeof turn.response?.answer === 'string' && turn.response.answer.trim()
          ? [{ role: 'assistant' as const, content: String(turn.response.answer).slice(0, 1200) }]
          : []),
      ])

    const widgets: GenerativeWidget[] = []
    let writeLine: ((chunk: Record<string, unknown>) => void) | null = null

    if (wantsNdjson) {
      reply.raw.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-cache',
        'X-Accel-Buffering': 'no',
      })
      writeLine = (chunk) => {
        if (!reply.raw.destroyed) {
          reply.raw.write(`${JSON.stringify(chunk)}\n`)
        }
      }
      writeLine({ type: 'status', turnId, message: 'Đang suy luận…' })
    }

    const emitWidget = (widget: GenerativeWidget) => {
      const checked = GenerativeWidgetSchema.safeParse(widget)
      if (!checked.success) return
      if (widgets.length < 4 && !widgets.some((w) => w.id === checked.data.id)) {
        widgets.push(checked.data)
      }
      writeLine?.({ type: 'widget', turnId, widget: checked.data })
    }

    const tools = createUnifiedCoreTools({
      pool,
      boss: options.boss ?? null,
      ownerId,
      signal: abortController.signal,
      emitWidget,
      appointments: options.appointments,
    })

    let activeGoalsSummary = ''
    if (pool) {
      try {
        const {
          rows: [hasGoals],
        } = await pool.query<{ ok: boolean }>(
          "SELECT to_regclass('public.standing_goals') IS NOT NULL AS ok",
        )
        if (hasGoals?.ok) {
          const goals = (await listGoals(pool, ownerId))
            .filter((g) => g.status === 'active')
            .slice(0, 6)
          if (goals.length > 0) {
            activeGoalsSummary = goals
              .map(
                (g) =>
                  `- [${g.priority}/${g.domain}] ${g.title}${g.lastDecision ? ` (last: ${g.lastDecision})` : ''}`,
              )
              .join('\n')
          }
        }
      } catch {
        activeGoalsSummary = ''
      }
    }

    const systemInstructions = buildSystemPrompt(activeGoalsSummary)

    const runWithModel = async (
      modelToUse: typeof resolved.model,
      providerName: string,
      modelId: string,
    ) => {
      const agent = new ToolLoopAgent({
        model: modelToUse,
        instructions: systemInstructions,
        tools,
        stopWhen: stepCountIs(6),
        maxRetries: 0,
      })

      const stream = await agent.stream({
        messages: [...recentMessages, { role: 'user', content: input.message }],
        abortSignal: abortController.signal,
      })

      let fullText = ''
      let stepCount = 0
      try {
        for await (const part of stream.fullStream) {
          if (part.type === 'start-step') {
            stepCount += 1
          } else if (part.type === 'error') {
            throw part.error
          } else if (part.type === 'tool-call') {
            writeLine?.({
              type: 'step',
              turnId,
              label: `Gọi công cụ ${part.toolName}`,
              detail:
                typeof part.input === 'object' && part.input !== null
                  ? redactSecrets(JSON.stringify(part.input), []).slice(0, 160)
                  : '',
            })
          } else if (part.type === 'tool-result') {
            writeLine?.({
              type: 'step',
              turnId,
              label: `Hoàn tất ${part.toolName}`,
              detail: 'Đã nhận dữ liệu phản hồi có cấu trúc.',
            })
          } else if (part.type === 'text-delta' && part.text) {
            fullText += part.text
            writeLine?.({ type: 'text', turnId, text: part.text })
          }
        }
      } finally {
        if (pool) {
          await recordLlmRpdUsage(pool, {
            ownerId,
            provider: providerName,
            modelId,
            purpose: 'chat',
            count: Math.max(1, stepCount),
          }).catch(() => {})
        }
      }
      return fullText.trim()
    }

    let answer = ''
    let usedProvider = resolved.provider
    let usedModel = resolved.modelId
    const startedAt = Date.now()

    try {
      answer = await runWithModel(resolved.model, usedProvider, usedModel)
    } catch (primaryErr) {
      if (resolved.fallback && !abortController.signal.aborted) {
        try {
          usedProvider = resolved.fallback.provider
          usedModel = resolved.fallback.modelId
          answer = await runWithModel(resolved.fallback.model, usedProvider, usedModel)
        } catch (fallbackErr) {
          const msg = redactSecrets(
            fallbackErr instanceof Error ? fallbackErr.message : 'Model error',
            [],
          ).slice(0, 200)
          if (wantsNdjson) {
            writeLine?.({ type: 'error', turnId, message: msg })
            reply.raw.end()
            return
          }
          return reply.code(502).send({ code: 'model-failed', error: msg })
        }
      } else {
        const msg = redactSecrets(
          primaryErr instanceof Error ? primaryErr.message : 'Model error',
          [],
        ).slice(0, 200)
        if (wantsNdjson) {
          writeLine?.({ type: 'error', turnId, message: msg })
          reply.raw.end()
          return
        }
        return reply.code(502).send({ code: 'model-failed', error: msg })
      }
    }

    const responseRecord = {
      answer:
        answer ||
        (widgets.length ? 'Mình đã cập nhật thông tin bên dưới.' : 'Mình chưa tạo được phản hồi.'),
      source: 'model',
      route: 'unified',
      widgets,
      provider: usedProvider,
      model: usedModel,
      latencyMs: Date.now() - startedAt,
    }

    const client = pool ? await pool.connect() : null
    try {
      await conversations.append(client, ownerId, input.conversationId, {
        id: turnId,
        message: input.message,
        createdAt: new Date().toISOString(),
        response: responseRecord,
      })
    } finally {
      client?.release()
    }

    const turnPayload = {
      id: turnId,
      message: input.message,
      createdAt: new Date().toISOString(),
      response: responseRecord,
    }

    if (wantsNdjson) {
      writeLine?.({ type: 'done', turnId, turn: turnPayload })
      reply.raw.end()
      return
    }
    return turnPayload
  })
}
