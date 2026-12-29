import { tool, type LanguageModel } from 'ai'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { GenerativeWidget } from '../../../../../shared/generative-ui.ts'
import { runAgentModel } from '../../harness/runtime.mjs'
import type { AgentAction, AgentResponse } from '../../contracts/agent-turn.ts'
import { checkWalletBudget } from '../../tools/check-wallet-budget.mjs'
import { checkCalendarFit, getCalendarLoader } from '../../tools/check-calendar-fit.mjs'
import {
  filterWorkshopEvents,
  hydrateWorkshopEventSuggestions,
  hydrateWorkshopRegistrationResult,
  hydrateWorkshopScheduleChange,
  hydrateWorkshopTicketConfirm,
} from '../../../workshop/widgets.mjs'
import { evaluateEventAgainstCalendarAndTravel } from '../../../workshop/proactive.mjs'
import { readWallet } from '../../../wallet/routes.mjs'

type WorkshopAgentOptions = {
  app: FastifyInstance
  cookie?: string
  pool?: unknown
  ownerId?: string
  trace?: { event: (name: string, fields?: Record<string, unknown>) => void }
  onWidget?: (widget: GenerativeWidget) => void
  model: LanguageModel
  signal: AbortSignal
  contextSummary?: Record<string, unknown>
  loadLiveCalendar?: (recipient: string) => Promise<unknown>
}

type WorkshopEventSummary = {
  slug: string
  name: string
  location: string | null
  startsAt: string | null
  endsAt: string | null
  announcement?: string | null
  defaultPriceVnd: number | null
  available: boolean
  availableNumber: number | null
  registrable?: boolean
  items?: {
    id: number
    name: string
    amountVnd: number
    available: boolean
    availableNumber: number | null
  }[]
}

const statusLabels: Record<string, string> = {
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

const instructions = [
  'Bạn là WorkshopAgent của PAPA. Trả lời bằng tiếng Việt ngắn gọn, rõ ràng (tối đa 3 câu, xưng mình/bạn).',
  'Luôn dùng các tool đã cấp để đọc dữ liệu thật từ Pretix Test Mode, hồ sơ đăng ký, ví thử và lịch cá nhân của phiên hiện tại.',
  'Dùng currentTimeVietnam trong đầu vào khi cần đối chiếu các mốc như "hôm nay", "ngày mai", "tuần này", "cuối tuần này", "tuần sau", "tháng này".',
  'Khi người dùng hỏi mở về danh sách sự kiện (ví dụ "có sự kiện gì", "tuần này có sự kiện gì", "tháng 12 có gì") mà không nêu chủ đề và không yêu cầu gợi ý theo sở thích, phải gọi search_workshop_events không truyền query và không tự áp bộ lọc từ workshopInterests hay workshopMaxBudgetVnd.',
  'Chỉ áp dụng context.personalProfile (workshopInterests, workshopMaxBudgetVnd) làm bộ lọc khi người dùng chủ động hỏi gợi ý hợp gu, đúng sở thích hoặc trong ngân sách đã lưu.',
  'Khi người dùng hỏi theo mốc thời gian (ví dụ "tuần này", "cuối tuần này", "ngày mai", "tháng 12"), hãy quy đổi sang fromDate và toDate định dạng YYYY-MM-DD (giờ Việt Nam +07:00) dựa trên currentTimeVietnam rồi truyền vào search_workshop_events.',
  'Nếu tool trả về total > shown, hãy nêu rõ tổng số sự kiện khớp và nhắc người dùng có thể bấm mở trang Sự kiện để xem đầy đủ.',
  'Các thẻ giao diện (widget) đã tự hiển thị bảng giá, chỗ trống, ví và nút thao tác cho người dùng — chỉ tóm tắt ngắn gọn khớp factsSummary từ tool, không lặp lại toàn bộ bảng dài.',
  'Tuyệt đối không tự bịa sự kiện, không tự xác nhận đã đặt vé hoặc đã trừ tiền, và không lặp lại email cá nhân trong câu trả lời.',
  'Khi người dùng muốn chốt vé một sự kiện cụ thể, hãy gọi prepare_workshop_ticket để dựng thẻ xác nhận.',
].join('\n')

function addTwoHoursIso(startsAt: string): string {
  return new Date(Date.parse(startsAt) + 2 * 60 * 60 * 1000).toISOString()
}

export async function runWorkshopAgent(
  goal: string,
  options: WorkshopAgentOptions,
): Promise<AgentResponse> {
  const { app, cookie, pool, ownerId, trace, onWidget, model, signal } = options
  const headers = cookie ? { cookie } : {}
  const collectedActions: AgentAction[] = [{ kind: 'open-workshop' }]
  const collectedWidgets: GenerativeWidget[] = []
  let cachedEvents: WorkshopEventSummary[] | null = null
  let cachedAtIso: string | undefined

  function pushWidgets(widgets: GenerativeWidget[]) {
    for (const widget of widgets) {
      if (
        !widget ||
        collectedWidgets.some((w) => w.id === widget.id) ||
        collectedWidgets.length >= 3
      )
        continue
      collectedWidgets.push(widget)
      onWidget?.(widget)
    }
  }

  async function fetchEvents(): Promise<{
    events: WorkshopEventSummary[]
    wallet: unknown
    cachedAt?: string
  }> {
    const response = await app.inject({ url: '/api/workshop/events', headers, signal })
    if (response.statusCode !== 200) throw new Error('Workshop events unavailable')
    const data = response.json<{
      available: boolean
      cachedAt?: string
      events?: WorkshopEventSummary[]
      wallet?: unknown
    }>()
    if (!data.available) throw new Error('Workshop events unavailable')
    cachedEvents = data.events ?? []
    cachedAtIso = data.cachedAt
    return { events: cachedEvents, wallet: data.wallet ?? null, cachedAt: cachedAtIso }
  }

  const tools = {
    search_workshop_events: tool({
      description:
        'Tìm và lọc danh sách sự kiện (hội thảo, concert, triển lãm, thể thao, workshop...) trên Pretix Test Mode theo từ khóa, khoảng ngày (fromDate/toDate dạng YYYY-MM-DD theo giờ Việt Nam +07:00), mức giá tối đa hoặc tình trạng còn chỗ, đồng thời dựng thẻ gợi ý.',
      inputSchema: z.object({
        query: z.string().max(120).optional(),
        fromDate: z.string().trim().min(10).max(40).optional(),
        toDate: z.string().trim().min(10).max(40).optional(),
        maxPriceVnd: z.number().int().nonnegative().optional(),
        onlyAvailable: z.boolean().optional(),
      }),
      execute: async ({ query, fromDate, toDate, maxPriceVnd, onlyAvailable }) => {
        const { events, wallet, cachedAt } = await fetchEvents()
        const filtered = filterWorkshopEvents(events, {
          query,
          fromDate,
          toDate,
          maxPriceVnd,
          onlyAvailable,
        })
        const resolvedWallet =
          pool && ownerId ? await readWallet(pool, ownerId).catch(() => wallet) : wallet
        const hydrated = await hydrateWorkshopEventSuggestions({
          events: filtered,
          wallet: resolvedWallet,
          pool,
          ownerId,
          query,
          fromDate,
          toDate,
          cachedAt,
          loadLiveCalendar: options.loadLiveCalendar ?? getCalendarLoader(app),
        })
        pushWidgets(hydrated.widgets as GenerativeWidget[])
        const shown = Math.min(filtered.length, 6)
        return {
          total: filtered.length,
          shown,
          totalCatalog: events.length,
          factsSummary: hydrated.factsSummary,
          events: filtered.slice(0, 6).map((event: WorkshopEventSummary) => ({
            slug: event.slug,
            name: event.name,
            location: event.location,
            startsAt: event.startsAt,
            endsAt: event.endsAt,
            announcement: event.announcement ?? null,
            defaultPriceVnd: event.defaultPriceVnd,
            available: event.available,
            availableNumber: event.availableNumber,
          })),
        }
      },
    }),

    prepare_workshop_ticket: tool({
      description:
        'Dựng thẻ xác nhận chốt vé thử (kèm đối chiếu ví & hóa đơn 7 ngày nếu cần) cho một sự kiện cụ thể.',
      inputSchema: z.object({
        eventSlug: z.string().trim().min(1).max(64),
      }),
      execute: async ({ eventSlug }) => {
        const events = cachedEvents ?? (await fetchEvents()).events
        const target = events.find((event) => event.slug === eventSlug)
        if (!target)
          return {
            found: false,
            reason: 'Không tìm thấy sự kiện với mã này trên Pretix Test Mode.',
          }
        const [resolvedWallet, prefillRes] = await Promise.all([
          pool && ownerId ? readWallet(pool, ownerId).catch(() => null) : Promise.resolve(null),
          pool && ownerId && typeof (pool as { query?: unknown }).query === 'function'
            ? (
                pool as {
                  query: (
                    sql: string,
                    params: unknown[],
                  ) => Promise<{ rows?: Array<Record<string, unknown>> }>
                }
              )
                .query(
                  `SELECT attendee_name, attendee_email FROM workshop_registrations
                   WHERE recipient = $1 AND attendee_name IS NOT NULL AND attendee_email IS NOT NULL
                   ORDER BY created_at DESC LIMIT 1`,
                  [ownerId],
                )
                .catch(() => ({ rows: [] }))
            : Promise.resolve({ rows: [] }),
        ])
        const prefillRow = prefillRes?.rows?.[0]
        const attendeePrefill = prefillRow
          ? {
              name: typeof prefillRow.attendee_name === 'string' ? prefillRow.attendee_name : null,
              email:
                typeof prefillRow.attendee_email === 'string' ? prefillRow.attendee_email : null,
            }
          : undefined
        const hydrated = await hydrateWorkshopTicketConfirm({
          event: target,
          wallet: resolvedWallet,
          pool,
          ownerId,
          attendeePrefill,
          loadLiveCalendar: options.loadLiveCalendar ?? getCalendarLoader(app),
        })
        pushWidgets(hydrated.widgets as GenerativeWidget[])
        return { found: true, factsSummary: hydrated.factsSummary }
      },
    }),

    get_workshop_registrations: tool({
      description:
        'Đọc danh sách hồ sơ đăng ký sự kiện hiện có của phiên người dùng và dựng thẻ kết quả đăng ký.',
      inputSchema: z.object({}),
      execute: async () => {
        const response = await app.inject({ url: '/api/workshop/registrations', headers, signal })
        if (response.statusCode !== 200) throw new Error('Workshop registrations unavailable')
        const data = response.json<{ available: boolean; items?: Array<Record<string, unknown>> }>()
        if (!data.available) throw new Error('Workshop registrations unavailable')
        const rawItems = data.items ?? []
        const items = rawItems.slice(0, 6).map((item) => ({
          id: String(item.id ?? ''),
          eventSlug: String(item.eventSlug ?? ''),
          eventName: String(item.eventName ?? ''),
          startsAt: item.startsAt ? String(item.startsAt) : null,
          endsAt: item.endsAt ? String(item.endsAt) : null,
          eventLocation: item.eventLocation ? String(item.eventLocation) : null,
          amountVnd: typeof item.amountVnd === 'number' ? item.amountVnd : null,
          pretixOrderCode: item.pretixOrderCode ? String(item.pretixOrderCode) : null,
          status: statusLabels[String(item.status ?? '')] ?? String(item.status ?? ''),
          rawStatus: String(item.status ?? ''),
          reconcileState: String(item.reconcileState ?? 'synced'),
        }))
        const latestActiveRaw = rawItems.find(
          (item) =>
            item?.id && !['cancelled', 'canceled', 'expired'].includes(String(item.status ?? '')),
        )
        let scheduleConflictSummary: string | null = null
        if (latestActiveRaw && typeof latestActiveRaw.id === 'string') {
          const hydrated = await hydrateWorkshopRegistrationResult({
            registration: latestActiveRaw,
            pool,
            ownerId,
          })
          pushWidgets(hydrated.widgets as GenerativeWidget[])
          if (pool && ownerId && latestActiveRaw.startsAt) {
            const calConflict = await evaluateEventAgainstCalendarAndTravel(
              pool,
              ownerId,
              {
                slug: String(latestActiveRaw.eventSlug ?? ''),
                name: String(latestActiveRaw.eventName ?? ''),
                location: latestActiveRaw.eventLocation
                  ? String(latestActiveRaw.eventLocation)
                  : null,
                startsAt: String(latestActiveRaw.startsAt),
                endsAt: latestActiveRaw.endsAt
                  ? String(latestActiveRaw.endsAt)
                  : addTwoHoursIso(String(latestActiveRaw.startsAt)),
              },
              undefined,
              { loadLiveCalendar: options.loadLiveCalendar ?? getCalendarLoader(app) },
            ).catch(() => null)
            if (
              calConflict &&
              (calConflict.status === 'overlap' || calConflict.status === 'tight_transfer')
            ) {
              const startsIso = String(latestActiveRaw.startsAt)
              const endsIso = latestActiveRaw.endsAt
                ? String(latestActiveRaw.endsAt)
                : addTwoHoursIso(startsIso)
              const schedHydrated = await hydrateWorkshopScheduleChange({
                registration: latestActiveRaw,
                conflict: calConflict,
                previousSchedule: { startsAt: startsIso, endsAt: endsIso },
                newSchedule: { startsAt: startsIso, endsAt: endsIso },
                pool,
                ownerId,
              })
              pushWidgets(schedHydrated.widgets as GenerativeWidget[])
              scheduleConflictSummary = schedHydrated.factsSummary
            }
          }
        }
        const latestActive = items.find(
          (item) => item.id && !['cancelled', 'canceled', 'expired'].includes(item.rawStatus),
        )
        if (latestActive?.id) {
          collectedActions.push({
            kind: 'open-workshop',
            id: latestActive.id,
            label: `Mở hồ sơ · ${latestActive.eventName}`,
          })
          if (latestActive.rawStatus === 'confirmed' && latestActive.startsAt) {
            collectedActions.push({
              kind: 'create-calendar-event',
              draft: {
                title: latestActive.eventName,
                startAt: latestActive.startsAt,
                endAt: latestActive.endsAt ?? addTwoHoursIso(latestActive.startsAt),
                location: latestActive.eventLocation ?? '',
              },
            })
          }
        }
        return {
          total: items.length,
          items,
          ...(scheduleConflictSummary ? { scheduleConflictSummary } : {}),
        }
      },
    }),

    check_workshop_readiness: tool({
      description:
        'Kiểm tra chéo điều kiện đăng ký (ví khả dụng sau hóa đơn 7 ngày, lịch cá nhân trùng/sát giờ, thời tiết) cho một sự kiện.',
      inputSchema: z.object({
        eventSlug: z.string().trim().min(1).max(64),
      }),
      execute: async ({ eventSlug }) => {
        const events = cachedEvents ?? (await fetchEvents()).events
        const target = events.find((event) => event.slug === eventSlug)
        if (!target)
          return {
            found: false,
            reason: 'Không tìm thấy sự kiện với mã này trên Pretix Test Mode.',
          }

        const priceVnd = target.defaultPriceVnd ?? 0
        const profileBudget = (
          options.contextSummary?.personalProfile as { workshopMaxBudgetVnd?: unknown } | undefined
        )?.workshopMaxBudgetVnd
        const budgetCapVnd =
          typeof profileBudget === 'number' && Number.isFinite(profileBudget) && profileBudget >= 0
            ? Math.trunc(profileBudget)
            : null
        const [walletCheck, calendarCheck] = await Promise.all([
          checkWalletBudget({
            pool,
            ownerId,
            itemCostVnd: priceVnd,
            budgetCapVnd,
          }),
          checkCalendarFit({
            pool,
            recipient: ownerId,
            event: target,
            loadLiveCalendar: options.loadLiveCalendar ?? getCalendarLoader(app),
          }),
        ])

        const affordable =
          priceVnd === 0 ||
          (walletCheck.availableVnd !== null && priceVnd <= walletCheck.availableVnd)

        return {
          found: true,
          slug: target.slug,
          name: target.name,
          available: target.available,
          availableNumber: target.availableNumber,
          priceVnd,
          wallet: {
            balanceVnd: walletCheck.balanceVnd,
            bills7dVnd: walletCheck.bills7dVnd,
            availableVnd: walletCheck.availableVnd,
            affordable,
            verdict: walletCheck.verdict,
          },
          calendar: {
            status: calendarCheck.status,
            reason: 'reason' in calendarCheck ? calendarCheck.reason : null,
            rainProbability: calendarCheck.rainProbability ?? null,
          },
        }
      },
    }),

    get_workshop_watches: tool({
      description: 'Đọc sở thích sự kiện và các cơ hội/gợi ý (UJ1/UJ2) đang theo dõi trong phiên.',
      inputSchema: z.object({}),
      execute: async () => {
        const [watchesRes, profileRes] = await Promise.all([
          app.inject({ url: '/api/workshop/watches', headers, signal }).catch(() => null),
          app.inject({ url: '/api/workshop/profile', headers, signal }).catch(() => null),
        ])
        const watches =
          watchesRes?.statusCode === 200
            ? (watchesRes.json<{ items?: unknown[] }>().items ?? [])
            : []
        const profile =
          profileRes?.statusCode === 200
            ? profileRes.json()
            : { preferredKeywords: [], maxBudgetVnd: null }
        return { profile, watches: watches.slice(0, 6) }
      },
    }),
  }

  const currentTimeVietnam = `${new Intl.DateTimeFormat('vi-VN', {
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(new Date())} (Asia/Ho_Chi_Minh)`

  const promptPayload = JSON.stringify({
    goal,
    currentTimeVietnam,
    ...(options.contextSummary && Object.keys(options.contextSummary).length
      ? { context: options.contextSummary }
      : {}),
  })

  const answer = await runAgentModel({
    model,
    system: instructions,
    prompt: promptPayload,
    tools,
    trace,
    stage: 'agent.workshop',
    timeoutMs: 25_000,
    maxSteps: 5,
    maxRetries: 0,
    schema: undefined,
    signal,
  })

  return {
    answer:
      String(answer).trim() ||
      'Mình đã kiểm tra thông tin sự kiện cho bạn. Bạn có thể mở trang Sự kiện để xem chi tiết.',
    actions: collectedActions,
    ...(collectedWidgets.length ? { widgets: collectedWidgets } : {}),
  }
}
