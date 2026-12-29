import type { LanguageModel } from 'ai'
import type { FastifyInstance } from 'fastify'
import type { GenerativeWidget } from '../../../../../shared/generative-ui.ts'
import type { AgentResponse } from '../../contracts/agent-turn.ts'
import { asksWorkshopRegistration } from '../../routing/scope.ts'
import {
  hydrateWorkshopEventSuggestions,
  hydrateWorkshopRegistrationResult,
} from '../../../workshop/widgets.mjs'
import { readWallet } from '../../../wallet/routes.mjs'
import { modelFromEnvironment } from '../../vercel.mjs'
import { agentErrorStatus } from '../../harness/runtime.mjs'
import { getCalendarLoader } from '../../tools/check-calendar-fit.mjs'
import { runWorkshopAgent } from './workshop-agent.ts'

type WorkshopOptions = {
  pool?: unknown
  ownerId?: string
  trace?: { event: (name: string, fields?: Record<string, unknown>) => void }
  onWidget?: (widget: GenerativeWidget) => void
  model?: LanguageModel
  contextSummary?: Record<string, unknown>
  loadLiveCalendar?: (recipient: string) => Promise<unknown>
}

export async function answerWorkshop(
  app: FastifyInstance,
  cookie: string | undefined,
  goal: string,
  signal: AbortSignal,
  options: WorkshopOptions = {},
): Promise<AgentResponse> {
  const loadLiveCalendar = options.loadLiveCalendar ?? getCalendarLoader(app) ?? undefined
  if (process.env.PAPA_AI === '1' || options.model) {
    try {
      const model = options.model ?? modelFromEnvironment()
      return await runWorkshopAgent(goal, {
        app,
        cookie,
        pool: options.pool,
        ownerId: options.ownerId,
        trace: options.trace,
        onWidget: options.onWidget,
        model,
        signal,
        contextSummary: options.contextSummary,
        loadLiveCalendar,
      })
    } catch (error) {
      if (signal.aborted) throw error
      const status = agentErrorStatus(error)
      if (status === 429 || status === 503) throw error
      app.log?.warn?.(
        { errorName: error instanceof Error ? error.name : 'Error' },
        'WorkshopAgent fallback to deterministic reader',
      )
    }
  }

  const headers = { cookie }
  const actions = [{ kind: 'open-workshop' }]
  if (asksWorkshopRegistration(goal)) {
    const response = await app.inject({ url: '/api/workshop/registrations', headers, signal })
    if (response.statusCode !== 200) throw new Error('Workshop registrations unavailable')
    const data = response.json<{ available: boolean; items?: Array<Record<string, unknown>> }>()
    if (!data.available) throw new Error('Workshop registrations unavailable')
    const statuses: Record<string, string> = {
      confirmed: 'Đã xác nhận',
      pending: 'Đang chờ',
      reserved: 'Đã giữ chỗ',
      pending_payment: 'Chờ thanh toán',
      registered: 'Đã đăng ký',
      paid: 'Đã thanh toán',
      canceled: 'Đã hủy',
      cancelled: 'Đã hủy',
      expired: 'Hết hạn',
    }
    const rawItems = data.items ?? []
    const items = rawItems
      .slice(0, 5)
      .map(
        (item) =>
          `${String(item.eventName ?? '')} · ${statuses[String(item.status ?? '')] ?? String(item.status ?? '')}`,
      )
    let widgets: GenerativeWidget[] | undefined
    const latestActiveRaw = rawItems.find(
      (item) =>
        typeof item?.id === 'string' &&
        /^[0-9a-f-]{36}$/i.test(item.id) &&
        item.status !== 'cancelled',
    )
    if (latestActiveRaw) {
      const hydrated = await hydrateWorkshopRegistrationResult({
        registration: latestActiveRaw,
        pool: options.pool,
        ownerId: options.ownerId,
      })
      widgets = hydrated.widgets as GenerativeWidget[]
      for (const w of widgets) options.onWidget?.(w)
    }
    return {
      answer: items.length
        ? 'Đăng ký sự kiện của bạn:\n' + items.join('\n')
        : 'Phiên này chưa có hồ sơ đăng ký sự kiện.',
      actions,
      ...(widgets?.length ? { widgets } : {}),
    }
  }
  const response = await app.inject({ url: '/api/workshop/events', headers, signal })
  if (response.statusCode !== 200) throw new Error('Workshop unavailable')
  const data = response.json<{
    available: boolean
    cachedAt?: string
    wallet?: unknown
    events?: Array<Record<string, unknown>>
  }>()
  if (!data.available) throw new Error('Workshop unavailable')
  const events = data.events ?? []
  const resolvedWallet =
    options.pool && options.ownerId
      ? await readWallet(options.pool, options.ownerId).catch(() => data.wallet ?? null)
      : (data.wallet ?? null)
  const hydrated = await hydrateWorkshopEventSuggestions({
    events,
    wallet: resolvedWallet,
    pool: options.pool,
    ownerId: options.ownerId,
    cachedAt: data.cachedAt,
    loadLiveCalendar,
  })
  const widgets = hydrated.widgets as GenerativeWidget[]
  for (const w of widgets) options.onWidget?.(w)
  const names = events
    .slice(0, 5)
    .map((event) => event.name ?? event.title)
    .filter(Boolean)
  return {
    answer: names.length
      ? 'Các sự kiện trên Pretix thử: ' + names.join(', ') + '.'
      : 'Nguồn Pretix thử hiện chưa trả về sự kiện nào.',
    actions,
    ...(widgets.length ? { widgets } : {}),
  }
}
