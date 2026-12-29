import { createHash } from 'node:crypto'
import { PassThrough } from 'node:stream'
import { streamText } from 'ai'
import { z } from 'zod'
import { transaction } from '../../platform/transaction.mjs'
import { answerCalendar } from './subagents/personal/home-calendar.mjs'
import { answerShopping } from './subagents/shopping/adapter.mjs'
import {
  addShoppingTurnLinks,
  addShoppingWidgetImages,
  shoppingWidgets,
} from './subagents/shopping/widgets.mjs'
import {
  buildHomeContext,
  financeThread,
  loadPersonalProfile,
  summarizePreviousTurn,
} from './context/home-context.mjs'
import { shouldExtractTaskMemory } from './adaptive/task-memory.js'
import { compactConversationHistory } from './context/compact-context.mjs'
import { handoff } from './context/handoff.js'
import {
  createConversationRepository,
  defaultConversationId,
} from './memory/conversation-repository.js'
import { homeAnswerLimit, runHomeAgent } from './routing/home-agent.js'
import { modelFromEnvironment } from './vercel.mjs'
import { answerWorkshop } from './subagents/workshop/adapter.js'
import {
  answerFinanceTask,
  financeReaders as createFinanceReaders,
} from './subagents/finance/wallet-context.mjs'
import { forecastEvidence } from './subagents/finance/finance-reply.mjs'
import { lockDemoWalletLedger } from '../wallet/ledger.mjs'
import { agentErrorStatus } from './harness/runtime.mjs'
import { agentTrace } from './harness/trace.mjs'
import { agentBudget } from './harness/budget.js'
import { homeScopeGuide } from './routing/instructions.js'
import {
  appointmentSelfTravel,
  asksAppointmentAlternative,
  asksRideBooking,
  declinesRideReview,
  requestsAppointmentRecommendation,
  targetedUnsupportedAnswer,
} from './routing/scope.js'
import { getCalendarLoader } from './tools/check-calendar-fit.mjs'
import { allowMemory, memoryGrant } from '../../platform/auth/privacy.ts'
import { GenerativeWidgetSchema } from '../../../shared/generative-ui.ts'

const inputSchema = z.object({
  id: z.string().uuid(),
  message: z.string().trim().min(1).max(2000),
  conversationId: z.string().uuid().default(defaultConversationId),
  mode: z.enum(['shopping', 'finance', 'personal']).optional(),
  entry: z.literal('shopping').optional(),
  resetContext: z.boolean().optional(),
  clearFocus: z.boolean().optional(),
  focusId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,128}$/)
    .optional(),
})
const mergeWidgets = (...lists) => {
  const seen = new Set()
  const merged = []
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const widget of list) {
      if (!widget || typeof widget.id !== 'string' || seen.has(widget.id)) continue
      seen.add(widget.id)
      merged.push(widget)
      if (merged.length >= 3) return merged
    }
  }
  return merged
}

function browserTurn({ id, message, createdAt, response }, conversationId) {
  const widgets =
    response.shopping && !response.widgets?.some((widget) => widget.domain === 'shopping')
      ? mergeWidgets(
          response.widgets,
          shoppingWidgets(response.shopping, { id, conversationId, fetchedAt: createdAt }),
        )
      : addShoppingWidgetImages(response.widgets, response.shopping)
  const linked = addShoppingTurnLinks(widgets, conversationId, id)
  const validatedWidgets = Array.isArray(linked)
    ? linked.flatMap((widget) => {
        const parsed = GenerativeWidgetSchema.safeParse(widget)
        return parsed.success ? [parsed.data] : []
      })
    : undefined
  return {
    id,
    message,
    createdAt,
    response: {
      answer: response.answer,
      actions: response.actions,
      source: response.source,
      route: response.route,
      shopping: response.shopping,
      tasks: response.tasks,
      finance: response.finance,
      financeBasis: response.financeBasis,
      widgets: validatedWidgets,
    },
  }
}

function extractRetryAfterSeconds(error) {
  const failure = error?.lastError ?? error
  const headers = failure?.responseHeaders ?? error?.responseHeaders
  const rawHeader = headers?.['retry-after'] ?? headers?.['Retry-After']
  if (rawHeader !== undefined) {
    const numeric = Number(rawHeader)
    if (Number.isFinite(numeric) && numeric > 0) {
      return String(Math.min(60, Math.max(4, Math.ceil(numeric))))
    }
  }
  const haystack = [failure?.message, failure?.responseBody, error?.message]
    .filter((v) => typeof v === 'string')
    .join(' ')
  const match = /retry\s+in\s+(\d+(?:\.\d+)?)s/i.exec(haystack)
  if (match) {
    const parsed = Number(match[1])
    if (Number.isFinite(parsed) && parsed > 0) {
      return String(Math.min(60, Math.max(4, Math.ceil(parsed))))
    }
  }
  return '4'
}

function buildGreetingAnswer(displayName, historyCount, message) {
  const name = typeof displayName === 'string' && displayName.trim() ? displayName.trim() : ''
  const named = [
    `Chào ${name}! Hôm nay mình có thể giúp gì cho bạn?`,
    `Chào ${name}! Bạn cần mình xem lịch, chuẩn bị giỏ Abby, kiểm ví hay tìm sự kiện không?`,
    `Chào ${name} nha! Hôm nay mình hỗ trợ bạn việc gì được đây?`,
  ]
  const generic = [
    'Chào bạn! Hôm nay mình có thể giúp gì?',
    'Chào bạn! Bạn cần mình xem lịch, chuẩn bị giỏ Abby, tra sự kiện hay kiểm tra ví thử không?',
    'Chào bạn! Hôm nay bạn muốn mình hỗ trợ việc gì nha?',
  ]
  const pool = name ? named : generic
  const idx = historyCount === 0 ? 0 : (historyCount + String(message ?? '').length) % pool.length
  return pool[idx]
}

async function streamImmediateChoice({
  choice,
  model,
  signal,
  message,
  mode,
  personalProfile,
  topics,
  previousTurn,
  conversationSummary,
  onHomeUpdate,
  fallbackText,
}) {
  const system =
    choice === 'capabilities'
      ? [
          'Bạn là PAPA, trợ lý cá nhân tiếng Việt thân thiện (xưng mình, gọi bạn).',
          'Giới thiệu ngắn gọn (2–3 câu), tự nhiên, cá nhân hóa theo tên trong personalProfile hoặc mode hiện tại nếu có.',
          'CHỈ nêu đúng 4 năng lực thật sau của PAPA, không thêm năng lực khác:',
          '1) Xem lịch cá nhân (Google Calendar / Lịch PAPA), kiểm tra lịch trống, tạo/sửa/hủy và nhắc cuộc hẹn.',
          '2) Tìm sản phẩm, kiểm tồn chi nhánh, tra công thức và lên đề xuất giỏ hàng Abby.',
          '3) Xem số dư ví thử, hóa đơn 7 ngày tới và theo dõi hồ sơ đối soát khoản ứng.',
          '4) Tìm sự kiện (hội thảo, concert, triển lãm, workshop trên Pretix Test Mode), đối chiếu ví/lịch và kiểm tra hồ sơ đăng ký.',
          'Tuyệt đối không nhận hỗ trợ đặt vé máy bay, gọi Grab thật, viết/chạy code hay tự gửi tin nhắn/email.',
        ].join(' ')
      : [
          'Bạn là PAPA, trợ lý cá nhân tiếng Việt thân thiện (xưng mình, gọi bạn).',
          'Người dùng vừa nhắn câu chưa đủ rõ. Hãy hỏi làm rõ thật ngắn gọn (1–2 câu), tự nhiên, bám vào mode, previousTurn, topics và personalProfile nếu có.',
          'Gợi ý ngắn các hướng người dùng có thể trả lời tiếp để đỡ cụt. Không bịa dữ liệu riêng tư (số dư, lịch, tồn kho).',
        ].join(' ')

  try {
    const result = streamText({
      model,
      abortSignal: signal,
      maxRetries: 0,
      maxOutputTokens: 450,
      providerOptions: { google: { thinkingConfig: { thinkingLevel: 'low' } } },
      system,
      prompt: JSON.stringify({
        message,
        currentTimeVietnam: `${new Intl.DateTimeFormat('vi-VN', {
          weekday: 'long',
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'Asia/Ho_Chi_Minh',
        }).format(new Date())} (Asia/Ho_Chi_Minh)`,
        ...(mode ? { mode } : {}),
        ...(personalProfile ? { personalProfile } : {}),
        ...(previousTurn ? { previousTurn } : {}),
        ...(conversationSummary ? { conversationSummary } : {}),
        topics: topics.slice(-4),
      }),
    })
    let text = ''
    for await (const part of result.fullStream) {
      if (part.type === 'error') throw part.error
      if (part.type !== 'text-delta') continue
      text += part.text
      onHomeUpdate?.({ text: part.text })
    }
    return text.trim() || fallbackText
  } catch (error) {
    if (signal.aborted) throw error
    return fallbackText
  }
}

function sessionCookie(request, reply) {
  const setCookie = reply.getHeader('set-cookie')
  const cookie = Array.isArray(setCookie) ? setCookie[0] : setCookie
  return typeof cookie === 'string' ? cookie.split(';', 1)[0] : request.headers.cookie
}

async function answer(
  app,
  appointments,
  pool,
  scope,
  sessionHeaders,
  input,
  history,
  trace,
  homeModel,
  homeDecision,
  onOutcome,
  onShoppingEvent,
  onHomeUpdate,
  financeOptions,
) {
  const { cookie } = sessionHeaders
  const { message, mode } = input
  const restart = history.findLastIndex((turn) => turn.response.resetContext)
  history = input.resetContext ? [] : restart < 0 ? history : history.slice(restart)
  function shopping(task) {
    const id =
      task.conversationId === defaultConversationId && !task.delegated
        ? task.requestId
        : createHash('sha256')
            .update(
              JSON.stringify([
                task.conversationId,
                task.requestId,
                task.delegated ? task.goal : null,
              ]),
            )
            .digest('hex')
    return answerShopping(app, sessionHeaders, { id, message: task.goal }, task, trace, {
      onEvent: onShoppingEvent && ((event) => onShoppingEvent(id, event)),
      shoppingPage: input.entry === 'shopping',
    })
  }
  if (input.entry === 'shopping') {
    return {
      route: 'shopping',
      ...(await shopping(handoff(scope, { domain: 'shopping', goal: message }))),
    }
  }
  const {
    recent,
    focusRef: focusId,
    topics,
    conversationSummary,
  } = buildHomeContext(history, input.focusId, input.clearFocus, financeOptions.summary)
  scope = {
    ...scope,
    focusRef: focusId,
    resetContext: input.resetContext,
    homeResetId: input.resetContext ? input.id : restart >= 0 ? history[0]?.id : undefined,
  }
  const shoppingContext = recent === 'shopping' || Boolean(history.at(-1)?.response.shopping)
  const useHomeModel = process.env.PAPA_AI === '1' || Boolean(homeModel)
  if (homeDecision) onHomeUpdate?.({ message: 'Đang xác định yêu cầu…' })
  const previous = history.at(-1)
  const previousTurn = summarizePreviousTurn(previous)
  const recentTopic =
    recent === 'general' && previous?.response.tasks?.length === 1
      ? previous.response.tasks[0].domain
      : recent
  const clarification = previousTurn?.needsClarification ? previousTurn.user : undefined
  const plainMessage = message
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replaceAll('đ', 'd')
  const explicitNonPersonalTerm =
    /\b(abby|nguyen lieu|gio hang|len gio|vao gio|brownie|banh ngot|flan|macaron|cookie|bot mi|cacao|ca cao|matcha|socola|chocolate|tai chinh|vi thu|so du|hoa don|tien dien|tien nuoc|hoan (?:coc|ung)|doi soat|ung tien|chi tieu|kiem chi|ngan sach|workshop|pretix)\b/.test(
      plainMessage,
    )
  const explicitPersonalTravel =
    !explicitNonPersonalTerm &&
    !targetedUnsupportedAnswer(message) &&
    Boolean(
      appointmentSelfTravel(message) ||
      asksRideBooking(message) ||
      declinesRideReview(message) ||
      requestsAppointmentRecommendation(message) ||
      (Boolean(focusId) && asksAppointmentAlternative(message)),
    )
  const useOfflineTravelBypass = process.env.PAPA_AI === '0' || !useHomeModel
  const decision =
    useOfflineTravelBypass && explicitPersonalTravel
      ? 'personal'
      : await homeDecision?.(
          {
            message,
            topics,
            hasAppointmentFocus: Boolean(focusId),
            clarification,
            mode,
            recentTopic,
            previousTurn,
            conversationSummary,
          },
          scope.signal,
        )
  const previousTopic = topics.at(-1)
  const followsFinance =
    previousTopic?.topic === 'finance' || previousTopic?.domains?.includes('finance')
  // Let the orchestrator resolve ambiguous continuations without private amounts.
  const choice =
    followsFinance && useHomeModel && ['clarify', 'conversation'].includes(decision)
      ? undefined
      : decision
  scope.signal.throwIfAborted()
  const targetedUnsupported = targetedUnsupportedAnswer(message)
  if (homeDecision) trace.event('chat.decision', { choice: choice ?? 'fallback' })
  if (choice === 'unsupported') {
    return {
      route: 'general',
      answer:
        'PAPA hiện hỗ trợ cuộc hẹn, chuẩn bị giỏ Abby, tìm sự kiện và xem ví thử. Mình chưa hỗ trợ yêu cầu này.',
      actions: [],
      source: 'decision',
    }
  }
  if (!choice && targetedUnsupported) {
    return { route: 'general', answer: targetedUnsupported, actions: [], source: 'decision' }
  }
  const immediate = {
    greeting: buildGreetingAnswer(scope.personalProfile?.displayName, history.length, message),
    capabilities:
      'Mình có thể giúp bạn tìm hàng và lên giỏ Abby, xem lịch và quản lý cuộc hẹn, đọc ví thử hoặc tra sự kiện.',
    clarify: shoppingContext
      ? 'Bạn đang hỏi về sản phẩm nào? Bạn có thể nêu tên hoặc thứ tự thẻ vừa hiện.'
      : 'Bạn muốn mình xem việc nào hoặc đang nói đến mục nào? Bạn cho mình thêm một chi tiết nhé.',
  }
  if (choice && Object.hasOwn(immediate, choice)) {
    const answer =
      useHomeModel && choice !== 'greeting'
        ? await streamImmediateChoice({
            choice,
            model: homeModel ?? modelFromEnvironment(),
            signal: scope.signal,
            message,
            mode,
            personalProfile: scope.personalProfile,
            topics,
            previousTurn,
            conversationSummary,
            onHomeUpdate,
            fallbackText: immediate[choice],
          })
        : immediate[choice]
    return {
      route: 'general',
      answer,
      actions: [],
      source: 'decision',
      needsClarification: choice === 'clarify',
    }
  }
  const latestWorkshop = topics.findLast((topic) => topic.workshop)?.workshop
  const workshopContext =
    latestWorkshop || scope.personalProfile || previousTurn?.assistantPrompt
      ? {
          ...(latestWorkshop ? { latestWorkshop } : {}),
          ...(scope.personalProfile ? { personalProfile: scope.personalProfile } : {}),
          ...(previousTurn?.assistantPrompt
            ? { previousPrompt: previousTurn.assistantPrompt }
            : {}),
        }
      : undefined
  const handlers = {
    personal: (task) =>
      answerCalendar({
        message: task.goal,
        history,
        appointments,
        pool,
        recipient: task.ownerId,
        focusId: task.focusRef,
        trace,
        signal: task.signal,
        personalProfile: task.personalProfile,
      }),
    shopping,
    finance: (task) => {
      const previousCases = history.at(-1)?.response.finance?.cases ?? []
      const focusRef =
        task.focusRef ?? (previousCases.length === 1 ? previousCases[0].id : undefined)
      return answerFinanceTask({ ...task, focusRef }, financeOptions.readers, {
        model: financeOptions.model,
        decision: financeOptions.decision,
        message,
        trace,
        onWidgets: financeOptions.onWidgets,
        history: history.slice(-6).map((turn, index) => ({
          id: 'turn_' + index,
          cartRevision: turn.response.financeBasis?.cartRevision,
          message: turn.message,
          ...(turn.response.route === 'finance' && { answer: turn.response.answer }),
          ...(turn.response.financeAnswer && { answer: turn.response.financeAnswer }),
          ...(turn.response.finance && {
            thread: financeThread(turn.response.finance),
            shownViews: turn.response.widgets
              ?.filter((widget) => widget.domain === 'finance')
              .map((widget) => widget.id),
          }),
          ...(turn.response.finance?.forecast && {
            forecast: forecastEvidence(turn.response.finance.forecast),
            knownForecast: forecastEvidence(turn.response.finance.forecast, 'known'),
            estimatedForecast: forecastEvidence(turn.response.finance.forecast, 'estimated'),
            walletRevision: turn.response.financeBasis?.walletRevision,
            displayedProjection: turn.response.widgets?.findLast(
              (widget) => widget.type === 'finance.budget_bar',
            )?.data.historyProjection,
          }),
        })),
      })
    },
    workshop: (task) =>
      answerWorkshop(app, cookie, task.goal, task.signal, {
        pool,
        ownerId: task.ownerId,
        trace,
        onWidget: financeOptions.onWidget,
        contextSummary: workshopContext,
        loadLiveCalendar:
          getCalendarLoader(app) ??
          (appointments?.loadCalendar
            ? (id) => appointments.loadCalendar(id, false, task.signal)
            : undefined),
      }),
  }
  if (choice && Object.hasOwn(handlers, choice)) {
    const route = choice
    onHomeUpdate?.({
      message: {
        shopping: 'Đang chuyển yêu cầu sang Mua sắm…',
        personal: 'Đang xem lịch và cuộc hẹn…',
        finance: 'Đang đọc dữ liệu tài chính…',
        workshop: 'Đang kiểm tra thông tin sự kiện…',
      }[route],
    })
    trace.event('chat.route.chosen', { route, inferred: Boolean(choice) })
    return { route, ...(await handlers[route](handoff(scope, { domain: route, goal: message }))) }
  }
  if (choice === 'conversation' && useHomeModel) {
    onHomeUpdate?.({ message: 'Đang chuẩn bị câu trả lời…' })
    const system = [
      homeScopeGuide,
      'Bạn là PAPA, trợ lý cá nhân tiếng Việt thân thiện và tự nhiên (xưng mình, gọi bạn).',
      'Trò chuyện tự nhiên, đồng cảm và giải đáp ngắn gọn (2–4 câu), đi thẳng vào trọng tâm câu hỏi đời sống, cảm xúc, sở thích hoặc thông tin chung.',
      'Nếu topics đã có lượt trước, không lặp lại lời chào ("Chào <Tên>, ...") ở đầu câu trả lời; chỉ chào khi bắt đầu phiên mới hoặc người dùng vừa chào.',
      'Không tự ý chèn lời mời dùng tính năng PAPA hay nhắc lại personalProfile (như sở thích sự kiện, giỏ Abby, lịch, ví) vào các câu hỏi kiến thức chung, ăn uống hay đời sống không liên quan.',
      'Khi người dùng yêu cầu soạn hoặc viết lời nhắn/bản nháp mới, bám sát đúng đối tượng, lý do và bối cảnh trong message hiện tại; không kéo theo đối tượng cũ ở lượt trước (như "sếp") khi message mới nêu đối tượng khác (như "buổi họp"), và không lặp lại lời từ chối gửi tin khi lượt này người dùng chỉ nhờ soạn nháp.',
      'Nếu người dùng thực sự bảo PAPA tự gửi tin nhắn/email hoặc đặt chuyến Grab/Be/vé/khách sạn bên ngoài (chứ không phải chỉ hỏi kiến thức hay nhờ soạn văn bản), hãy nêu rõ mình chưa hỗ trợ tự gửi/đặt trực tiếp và tặng sẵn mẫu tin nhắn để họ sao chép hoặc gợi ý kiểm tra trực tiếp trên ứng dụng ngoài.',
      'Chỉ gợi mở nhẹ một tính năng phù hợp (xem lịch, chuẩn bị giỏ Abby, tìm sự kiện, kiểm tra ví thử) hoặc dùng dữ kiện từ mode, conversationSummary, personalProfile khi câu hỏi thật sự chạm đúng nhu cầu đó, và không lặp lại gợi ý đã nói ở các lượt gần đây trong topics.',
      'Tuyệt đối không bịa số dư ví, lịch hẹn, giá hoặc tồn kho Abby, trạng thái vé sự kiện, và không nhận đã thao tác khi chưa chạy công cụ miền.',
      'Nếu người dùng hỏi dữ liệu riêng tư hay nghiệp vụ mà lượt này chưa tra, hãy nói rõ giới hạn đó và mời người dùng hỏi trực tiếp theo mảng cần xem.',
      'Khi người dùng hỏi ngày hoặc giờ hiện tại, luôn trả lời theo đúng trường currentTimeVietnam (múi giờ Asia/Ho_Chi_Minh) trong dữ liệu đầu vào.',
    ].join(' ')
    const prompt = JSON.stringify({
      message,
      mode,
      topics,
      conversationSummary,
      personalProfile: scope.personalProfile,
      currentTimeVietnam:
        new Intl.DateTimeFormat('vi-VN', {
          weekday: 'long',
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'Asia/Ho_Chi_Minh',
        }).format(new Date()) + ' (Asia/Ho_Chi_Minh)',
    })
    const result = streamText({
      model: homeModel ?? modelFromEnvironment(),
      abortSignal: scope.signal,
      maxRetries: 0,
      maxOutputTokens: 450,
      system,
      prompt,
    })
    let streamed = ''
    for await (const part of result.fullStream) {
      if (part.type === 'error') throw part.error
      if (part.type !== 'text-delta') continue
      streamed += part.text
      onHomeUpdate?.({ text: part.text })
    }
    if (streamed.trim())
      return { route: 'general', answer: streamed.trim(), actions: [], source: 'model' }
  }
  if (useHomeModel && choice !== 'conversation') {
    if (homeDecision) onHomeUpdate?.({ message: 'Đang chọn cách xử lý yêu cầu…' })
    const delegatedHandlers = Object.fromEntries(
      Object.entries(handlers).map(([domain, handle]) => [
        domain,
        (task) => handle({ ...task, delegated: true }),
      ]),
    )
    const result = await runHomeAgent(
      homeModel ?? modelFromEnvironment(),
      scope,
      delegatedHandlers,
      message,
      topics,
      onOutcome,
      onHomeUpdate && ((text) => onHomeUpdate({ text })),
      mode,
      scope.personalProfile,
      conversationSummary,
    )
    const completed = result.outcomes.filter((task) => task.status === 'ok')
    if (!completed.length) {
      const retry = result.outcomes.find((task) => task.retryStatus)
      if (retry) {
        throw Object.assign(new Error('Delegated request can be retried'), {
          statusCode: retry.retryStatus,
          ...(retry.retryAfter ? { responseHeaders: { 'retry-after': retry.retryAfter } } : {}),
        })
      }
    }
    trace.event('chat.orchestration.completed', {
      domains: result.outcomes.map((task) => task.domain),
      toolRounds: result.toolRounds,
    })
    if (result.outcomes.length) return { outcomes: result.outcomes, toolRounds: result.toolRounds }
    if (result.text.trim())
      return {
        route: 'general',
        answer: result.text.trim().slice(0, homeAnswerLimit),
        actions: [],
        source: 'model',
        toolRounds: result.toolRounds,
      }
  }
  return {
    route: 'general',
    answer: 'Mình chưa xử lý được yêu cầu này. Bạn có thể thử lại hoặc mở mục cần dùng.',
    actions: [],
    source: 'fallback',
  }
}

const unavailableDomain = {
  personal: 'Mình chưa đọc được lịch cho yêu cầu này.',
  shopping: 'Mình chưa đọc được giỏ hoặc nguồn Abby.',
  finance: 'Mình chưa đọc được ví thử.',
  workshop: 'Mình chưa đọc được dữ liệu sự kiện.',
}

const domainHeadings = {
  personal: '**Lịch cá nhân**',
  shopping: '**Mua sắm**',
  finance: '**Tài chính**',
  workshop: '**Sự kiện**',
}

const staleCalendar = {
  route: 'personal',
  answer: 'Lịch vừa thay đổi trong lúc mình tra. Bạn có thể mở Cá nhân để xem thông tin mới nhất.',
  actions: [{ kind: 'open-calendar' }],
}

async function calendarIsCurrent(client, response, recipient) {
  if (!client) return true
  if (response.calendarEpoch) {
    const connection = await client.query(
      `SELECT 1 FROM appointment_calendar_connections
      WHERE recipient = $1 AND connected_at::text = $2 FOR SHARE`,
      [recipient, response.calendarEpoch],
    )
    if (!connection.rowCount) return false
  }
  if (!response.calendarBasis?.length) return true
  const cases = await client.query(
    `SELECT a.id FROM appointment_cases a
    JOIN jsonb_to_recordset($2::jsonb) AS basis(id uuid, version integer, status text)
    ON a.id = basis.id AND a.version = basis.version
    WHERE a.recipient = $1 AND ((a.event->>'status' = 'cancelled') = (COALESCE(basis.status, '') = 'cancelled'))
      AND (a.event->>'startAt' IS NULL OR (a.event->>'startAt')::timestamptz > clock_timestamp()) FOR SHARE OF a`,
    [recipient, JSON.stringify(response.calendarBasis)],
  )
  return cases.rowCount === response.calendarBasis.length
}

async function finalizeResponse(client, draft, recipient, trace, readers) {
  async function financeIsCurrent(response) {
    if (!response.financeBasis) return true
    if (client) await client.query('SAVEPOINT finance_validation')
    try {
      const basis = response.financeBasis
      const cart = basis.cartRevision === undefined ? null : await readers.cart?.(client)
      // Same ledger lock as wallet writes; never publish an answer based on an obsolete balance.
      if (client) await lockDemoWalletLedger(client, recipient)
      const wallet = await readers.wallet(client)
      if (wallet?.revision !== basis.walletRevision) return false
      for (const item of basis.cases)
        if ((await readers.case(item.id, client))?.revision !== item.version) return false
      if (basis.cartRevision !== undefined && cart?.revision !== basis.cartRevision) return false
      return true
    } catch {
      if (client) await client.query('ROLLBACK TO SAVEPOINT finance_validation')
      trace.event('finance.commit.unavailable')
      return false
    } finally {
      if (client) await client.query('RELEASE SAVEPOINT finance_validation')
    }
  }
  const staleFinance = {
    route: 'finance',
    answer:
      'Dữ liệu tài chính vừa thay đổi hoặc chưa đọc lại được. Bạn xem ví hoặc hỏi lại để tính theo dữ liệu mới.',
    actions: [{ kind: 'open-finance' }],
  }
  if (!draft.outcomes) {
    if (!(await financeIsCurrent(draft))) return staleFinance
    if (await calendarIsCurrent(client, draft, recipient)) return draft
    trace.event('calendar.commit.stale')
    return { ...staleCalendar }
  }
  const outcomes = []
  for (const outcome of draft.outcomes) {
    if (
      outcome.status === 'ok' &&
      outcome.domain === 'finance' &&
      !(await financeIsCurrent(outcome.response))
    ) {
      outcomes.push({ ...outcome, status: 'stale', response: staleFinance })
      continue
    }
    if (
      outcome.status === 'ok' &&
      outcome.domain === 'personal' &&
      !(await calendarIsCurrent(client, outcome.response, recipient))
    ) {
      trace.event('calendar.commit.stale')
      outcomes.push({ ...outcome, status: 'stale', response: staleCalendar })
    } else {
      outcomes.push(outcome)
    }
  }
  const completed = outcomes.filter((task) => task.status === 'ok')
  const personal = completed.findLast((task) => task.domain === 'personal')?.response
  const shopping = completed.findLast((task) => task.domain === 'shopping')?.response.shopping
  const finance = completed.findLast((task) => task.domain === 'finance')?.response
  const actions = outcomes.flatMap((task) => task.response?.actions ?? [])
  const widgets = mergeWidgets(...completed.map((task) => task.response?.widgets))
  const answerText =
    outcomes.length > 1
      ? outcomes
          .map((task) => {
            const body = task.response?.answer ?? unavailableDomain[task.domain]
            const heading = domainHeadings[task.domain]
            return heading ? `${heading}\n${body}` : body
          })
          .join('\n\n')
      : (outcomes[0]?.response?.answer ?? unavailableDomain[outcomes[0]?.domain] ?? '')

  return {
    ...personal,
    route: outcomes.length === 1 ? outcomes[0].domain : 'general',
    answer: answerText,
    actions: actions.filter(
      (action, index) =>
        action.kind === 'create-calendar-event' ||
        actions.findIndex((other) => other.kind === action.kind && other.id === action.id) ===
          index,
    ),
    tasks: outcomes.map(({ domain, status }) => ({ domain, status })),
    shopping,
    finance: finance?.finance,
    financeBasis: finance?.financeBasis,
    financeAnswer: finance?.answer,
    ...(widgets.length && { widgets }),
    shoppingToolRounds: completed
      .filter((task) => task.domain === 'shopping')
      .reduce((sum, task) => sum + (task.response.toolRounds ?? 0), 0),
  }
}

const compactQueue = 'papa-agent-compact-context'

/** @param {{ homeModel?: any, homeDecision?: any, adaptive?: any, shoppingHistory?: any, readShoppingCart?: any, financeModel?: any, financeDecision?: any, financeReaders?: any, taskMemory?: any, requireMemoryConsent?: boolean, compactionModel?: any, boss?: any }} [options] */
export function registerHomeChat(app, guest, pool, appointments, options = {}) {
  const {
    homeModel,
    homeDecision,
    adaptive,
    shoppingHistory,
    readShoppingCart,
    financeModel,
    financeDecision,
    financeReaders,
    taskMemory,
    requireMemoryConsent = false,
    compactionModel,
    boss,
  } = options
  const conversations = createConversationRepository()
  const active = new Set()
  const backgroundTasks = new Set()
  const compactionLocks = new Map()
  const lifecycleAbort = new AbortController()
  let databaseReady = false

  const activeCompactionModel = () =>
    compactionModel ?? (process.env.PAPA_AI === '1' ? modelFromEnvironment() : undefined)

  function withCompactionLock(scopeKey, action) {
    const previous = compactionLocks.get(scopeKey)
    const run = (previous ?? Promise.resolve()).catch(() => {}).then(action)
    compactionLocks.set(scopeKey, run)
    return run.finally(() => {
      if (compactionLocks.get(scopeKey) === run) {
        compactionLocks.delete(scopeKey)
      }
    })
  }

  async function runCompactionForConversation({ ownerId, conversationId, grant }) {
    return withCompactionLock(ownerId + ':' + conversationId, async () => {
      const model = activeCompactionModel()
      if (!model) return
      const db = databaseReady ? pool : null
      if (
        requireMemoryConsent &&
        (!db || !grant || !(await allowMemory(db, ownerId, true, false, grant)))
      )
        return
      const fullHistory = await conversations.list(db, ownerId, conversationId)
      const restart = fullHistory.findLastIndex((turn) => turn.response?.resetContext)
      const initialRestartId = restart >= 0 ? fullHistory[restart].id : null
      const postReset = restart < 0 ? fullHistory : fullHistory.slice(restart)
      if (postReset.length <= 16) return
      const olderTurns = postReset.slice(0, -16)
      const latestOlder = olderTurns.at(-1)
      if (!olderTurns.length || !latestOlder) return
      const existing = await conversations.readSummary(db, ownerId, conversationId)
      if (
        existing &&
        existing.coveredCount >= olderTurns.length &&
        existing.lastTurnId === latestOlder.id
      )
        return
      const summary = await compactConversationHistory({
        model,
        olderTurns,
        existingSummary: existing,
        signal: lifecycleAbort.signal,
      })
      if (!summary) return
      const latestHistory = await conversations.list(db, ownerId, conversationId)
      const latestRestart = latestHistory.findLastIndex((turn) => turn.response?.resetContext)
      const latestRestartId = latestRestart >= 0 ? latestHistory[latestRestart].id : null
      if (latestRestart >= 0 && latestRestartId !== initialRestartId) return
      const latestPostReset = latestRestart < 0 ? latestHistory : latestHistory.slice(latestRestart)
      const latestOlderWindow = latestPostReset.slice(0, -16)
      const oursIdx = latestOlderWindow.findLastIndex((turn) => turn.id === latestOlder.id)
      if (oursIdx < 0) return
      const latestSaved = await conversations.readSummary(db, ownerId, conversationId)
      if (latestSaved?.lastTurnId && latestSaved.lastTurnId !== existing?.lastTurnId) {
        const savedIdx = latestOlderWindow.findLastIndex(
          (turn) => turn.id === latestSaved.lastTurnId,
        )
        if (savedIdx >= oursIdx) return
      }
      const record = {
        summary,
        coveredCount: olderTurns.length,
        lastTurnId: latestOlder.id,
      }
      if (db && requireMemoryConsent) {
        await transaction(db, async (client) => {
          if (await allowMemory(client, ownerId, true, true, grant))
            await conversations.writeSummary(client, ownerId, conversationId, record)
        })
      } else await conversations.writeSummary(db, ownerId, conversationId, record)
    })
  }

  function trackBackground(promise) {
    backgroundTasks.add(promise)
    promise.finally(() => backgroundTasks.delete(promise))
  }

  if (pool)
    app.addHook('onReady', async () => {
      const {
        rows: [schema],
      } = await pool.query("SELECT to_regclass('agent_chat_turns') IS NOT NULL AS present")
      databaseReady = schema.present
      if (boss && databaseReady && (compactionModel || process.env.PAPA_AI === '1')) {
        await boss.createQueue(compactQueue, { policy: 'stately' })
        if (process.env.PAPA_WORKER === '0') return
        await boss.work(
          compactQueue,
          { pollingIntervalSeconds: 1, batchSize: 20, burstWhenBatchFull: true },
          async (jobs) => {
            const seen = new Set()
            for (const job of jobs) {
              const scopeKey = `${job.data.ownerId}:${job.data.conversationId}`
              if (seen.has(scopeKey)) continue
              seen.add(scopeKey)
              await runCompactionForConversation(job.data)
            }
          },
        )
      }
    })

  app.addHook('onClose', async () => {
    lifecycleAbort.abort()
    await Promise.allSettled([...backgroundTasks])
  })

  app.get('/api/chat', async (request, reply) => {
    const recipient = guest(request, reply)
    const selected = z
      .string()
      .uuid()
      .default(defaultConversationId)
      .safeParse(request.query?.conversationId)
    if (!selected.success) return reply.code(400).send()
    const turns = await conversations.list(databaseReady ? pool : null, recipient, selected.data)
    const directShoppingChats = shoppingHistory
      ? await shoppingHistory(recipient).catch((error) => {
          request.log.warn({ code: error.code }, 'Unable to load Shopping chat history')
          return []
        })
      : []
    const summaries = [
      ...(await conversations.summaries(databaseReady ? pool : null, recipient)),
      ...directShoppingChats,
    ]
      .sort(
        (left, right) =>
          (right.updatedAt ? +new Date(right.updatedAt) : 0) -
          (left.updatedAt ? +new Date(left.updatedAt) : 0),
      )
      .slice(0, 30)
      .map(({ id, title, mode }) => ({ id, title, ...(mode ? { mode } : {}) }))
    return {
      scope: createHash('sha256').update(recipient).digest('base64url'),
      ...(turns[0]?.response.conversationMode ? { mode: turns[0].response.conversationMode } : {}),
      turns: turns.map((turn) => browserTurn(turn, selected.data)),
      conversations: summaries,
    }
  })

  app.post('/api/chat', async (request, reply) => {
    const recipient = guest(request, reply)
    const parsed = inputSchema.safeParse(request.body)
    if (!parsed.success)
      return reply
        .code(400)
        .send({ code: 'invalid-input', message: 'Tin nhắn cần có từ 1 đến 2000 ký tự.' })
    const input = parsed.data
    const trace = agentTrace(request.log, input.id)
    const disconnect = new AbortController()
    const onClose = () => {
      if (!reply.raw.writableFinished) disconnect.abort()
    }
    const { totalMs } = agentBudget()
    const deadlineSignal = AbortSignal.timeout(totalMs)
    const scope = {
      ownerId: recipient,
      conversationId: input.conversationId,
      requestId: input.id,
      traceId: trace.id,
      deadline: Date.now() + totalMs,
      signal: AbortSignal.any([disconnect.signal, deadlineSignal]),
    }
    const begin = performance.now()
    reply.header('X-Agent-Trace', trace.id)
    if (active.has(recipient) || active.size >= 4)
      return reply.code(429).send({ code: 'chat-busy' })
    active.add(recipient)
    reply.raw.once('close', onClose)
    request.raw.socket.once('close', onClose)
    const wantsStream = String(request.headers.accept ?? '').includes('application/x-ndjson')
    let stream
    let drainPending = false
    function safeWrite(line) {
      if (!stream || stream.destroyed || stream.writableEnded || disconnect.signal.aborted) return
      const ok = stream.write(line)
      if (!ok && !drainPending) {
        drainPending = true
        stream.once('drain', () => {
          drainPending = false
        })
      }
    }
    function emitEvent(event) {
      if (!wantsStream || disconnect.signal.aborted) return
      if (!stream) {
        stream = new PassThrough()
        stream.on('error', () => disconnect.abort())
        reply
          .header('X-Accel-Buffering', 'no')
          .type('application/x-ndjson; charset=utf-8')
          .send(stream)
      }
      safeWrite(JSON.stringify(event) + '\n')
    }
    const emitTask = (task) => emitEvent({ type: 'task', ...task })
    function finish(status, payload, retryAfter) {
      if (stream) {
        if (!stream.destroyed && !stream.writableEnded) {
          stream.end(JSON.stringify({ type: 'result', status, payload, retryAfter }) + '\n')
        }
        return reply
      }
      if (retryAfter) reply.header('Retry-After', retryAfter)
      return reply.code(status).send(payload)
    }
    try {
      const replay = (existing) => {
        trace.event('chat.replay', {})
        return existing.message === input.message &&
          Boolean(existing.response.resetContext) === Boolean(input.resetContext) &&
          Boolean(existing.response.clearFocus) === Boolean(input.clearFocus) &&
          (existing.response.requestEntry ?? null) === (input.entry ?? null) &&
          (!Object.hasOwn(existing.response, 'requestFocus') ||
            existing.response.requestFocus === (input.focusId ?? null))
          ? existing
          : null
      }
      const history = await conversations.list(
        databaseReady ? pool : null,
        recipient,
        scope.conversationId,
      )
      const storedMode = history.at(-1)?.response.conversationMode
      const mode = history.length
        ? storedMode
        : scope.conversationId === defaultConversationId
          ? undefined
          : input.mode
      const existing = history.find((turn) => turn.id === input.id)
      if (existing) {
        const turn = replay(existing)
        return turn ? browserTurn(turn, scope.conversationId) : reply.code(409).send()
      }
      const restartIdx = history.findLastIndex((turn) => turn.response.resetContext)
      const activeLength = input.resetContext
        ? 0
        : restartIdx < 0
          ? history.length
          : history.length - restartIdx
      const grant = requireMemoryConsent
        ? databaseReady
          ? await memoryGrant(pool, recipient, true)
          : null
        : 'guest'
      const memoryEnabled = grant !== null
      const [personalProfile, summaryRecord] = await Promise.all([
        loadPersonalProfile(databaseReady ? pool : null, recipient, memoryEnabled),
        memoryEnabled && activeLength > 16
          ? conversations.readSummary(databaseReady ? pool : null, recipient, scope.conversationId)
          : null,
      ])
      const scoped = personalProfile ? { ...scope, personalProfile } : scope
      const review = memoryEnabled ? adaptive?.begin(scoped, history) : undefined
      const emittedWidgetIds = new Set()
      const onWidget = wantsStream
        ? (widget) => {
            if (
              typeof widget?.id !== 'string' ||
              emittedWidgetIds.has(widget.id) ||
              emittedWidgetIds.size >= 3
            )
              return
            emittedWidgetIds.add(widget.id)
            emitEvent({ type: 'widget', turnId: input.id, widget })
          }
        : undefined
      // Auth already checked the original POST. Preserve its origin evidence on the Shopping POST.
      const sessionHeaders = { cookie: sessionCookie(request, reply) }
      if (request.headers.origin) sessionHeaders.origin = request.headers.origin
      if (request.headers['sec-fetch-site'])
        sessionHeaders['sec-fetch-site'] = request.headers['sec-fetch-site']
      const cart = readShoppingCart && ((client) => readShoppingCart(recipient, client))
      const readers = financeReaders
        ? financeReaders(recipient, cart)
        : createFinanceReaders(pool, recipient, cart, requireMemoryConsent)
      const answerForTurn = await answer(
        app,
        appointments,
        pool,
        scoped,
        sessionHeaders,
        { ...input, mode },
        history,
        trace,
        homeModel,
        homeDecision,
        (task) => {
          if (!wantsStream) return
          // Calendar facts stay private until the source is revalidated at commit.
          if (
            task.status === 'ok' &&
            ((task.domain === 'personal' &&
              (task.response.calendarEpoch || task.response.calendarBasis?.length)) ||
              task.response.financeBasis)
          ) {
            emitTask({ domain: task.domain, status: 'checking' })
            return
          }
          emitTask({
            domain: task.domain,
            status: task.status,
            answer: task.response?.answer ?? unavailableDomain[task.domain],
          })
        },
        wantsStream
          ? (taskId, event) => {
              if (
                [
                  'progress',
                  'text-delta',
                  'answer',
                  'ingredients',
                  'recipe',
                  'products',
                  'market',
                  'widgets',
                ].includes(event.type)
              ) {
                emitEvent({ type: 'shopping-update', taskId, event })
              }
            }
          : undefined,
        wantsStream ? (event) => emitEvent({ type: 'home-update', event }) : undefined,
        {
          model: financeModel,
          decision: financeDecision,
          readers,
          onWidget,
          summary: summaryRecord?.summary,
          onWidgets: wantsStream
            ? async (widgets, basis) => {
                if (scope.signal.aborted) return
                const validate = (client) =>
                  finalizeResponse(
                    client,
                    { answer: '', actions: [], financeBasis: basis, widgets },
                    recipient,
                    trace,
                    readers,
                  )
                const checked = databaseReady
                  ? await transaction(pool, validate)
                  : await validate(null)
                if (checked.financeBasis) {
                  for (const widget of checked.widgets ?? []) onWidget(widget)
                }
              }
            : undefined,
        },
      )
      const checkDelivery = () => {
        disconnect.signal.throwIfAborted()
        if (!answerForTurn.outcomes?.some((task) => task.status === 'ok'))
          deadlineSignal.throwIfAborted()
      }
      checkDelivery()
      let shouldScheduleCompaction = false
      const run = async (client) => {
        if (client) {
          await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 29))', [recipient])
          const currentHistory = await conversations.list(client, recipient, scope.conversationId)
          const concurrent = currentHistory.find((turn) => turn.id === input.id)
          if (concurrent) return replay(concurrent)
          if (currentHistory.length && currentHistory.at(-1).response.conversationMode !== mode)
            return null
        }
        const response = await finalizeResponse(client, answerForTurn, recipient, trace, readers)
        if (mode) response.conversationMode = mode
        checkDelivery()
        response.requestFocus = input.focusId ?? null
        if (input.entry) response.requestEntry = input.entry
        if (input.resetContext) {
          response.resetContext = true
          await conversations.clearSummary(client, recipient, scope.conversationId)
        }
        if (input.clearFocus) response.clearFocus = true
        const turn = {
          id: input.id,
          message: input.message,
          response,
          createdAt: new Date().toISOString(),
        }
        const saved = await conversations.append(client, recipient, scope.conversationId, turn)
        const canRemember =
          memoryEnabled &&
          (!requireMemoryConsent ||
            (client && (await allowMemory(client, recipient, true, true, grant))))
        const shoppingCompleted =
          response.route === 'shopping' ||
          response.tasks?.some((task) => task.domain === 'shopping' && task.status === 'ok')
        if (canRemember && adaptive && shoppingCompleted && !scope.signal.aborted) {
          // An optional review must not prevent delivery when the queue is unavailable.
          if (client) await client.query('SAVEPOINT adaptive_review')
          try {
            await adaptive.complete(
              review,
              saved,
              response.shoppingToolRounds ?? response.toolRounds ?? 0,
              client ?? undefined,
            )
          } catch (error) {
            if (client) await client.query('ROLLBACK TO SAVEPOINT adaptive_review')
            trace.event('adaptive.enqueue.failed', { errorName: error?.name })
          }
          if (client) await client.query('RELEASE SAVEPOINT adaptive_review')
        }
        if (
          canRemember &&
          taskMemory &&
          !scope.signal.aborted &&
          shouldExtractTaskMemory({
            message: input.message,
            route: response.route,
            tasks: response.tasks,
            source: response.source,
          })
        ) {
          if (client) await client.query('SAVEPOINT task_memory_review')
          try {
            await taskMemory.enqueue(
              {
                ownerId: recipient,
                conversationId: scope.conversationId,
                turnId: saved.id,
                message: input.message,
                route: response.route,
                domains: response.tasks?.map((t) => t.domain),
              },
              client ?? undefined,
            )
          } catch (error) {
            if (client) await client.query('ROLLBACK TO SAVEPOINT task_memory_review')
            trace.event('task_memory.enqueue.failed', { errorName: error?.name })
          }
          if (client) await client.query('RELEASE SAVEPOINT task_memory_review')
        }
        const postResetLen = input.resetContext ? 1 : activeLength + 1
        shouldScheduleCompaction = canRemember && postResetLen > 16
        return saved
      }
      const turn = databaseReady ? await transaction(pool, run) : await run(null)
      if (turn && shouldScheduleCompaction && !scope.signal.aborted && activeCompactionModel()) {
        if (boss && databaseReady) {
          try {
            await transaction(pool, async (client) => {
              if (
                requireMemoryConsent &&
                !(await allowMemory(client, recipient, true, true, grant))
              )
                return
              await boss.send(
                compactQueue,
                { ownerId: recipient, conversationId: scope.conversationId, grant },
                {
                  singletonKey: `${recipient}:${scope.conversationId}`,
                  retryLimit: 2,
                  retryDelay: 15,
                  expireInSeconds: 60,
                  db: { executeSql: (sql, values) => client.query(sql, values) },
                },
              )
            })
          } catch (error) {
            trace.event('compact_context.enqueue.failed', { errorName: error?.name })
          }
        } else {
          trackBackground(
            runCompactionForConversation({
              ownerId: recipient,
              conversationId: scope.conversationId,
              grant,
            }).catch((error) => trace.event('compact_context.failed', { errorName: error?.name })),
          )
        }
      }
      trace.event('chat.finish', {
        route: turn?.response.route,
        outcome: turn ? 'ok' : 'conflict',
        elapsedMs: Math.round(performance.now() - begin),
      })
      return turn ? finish(200, browserTurn(turn, scope.conversationId)) : finish(409)
    } catch (error) {
      const status = deadlineSignal.aborted ? 504 : agentErrorStatus(error)
      if (stream) {
        request.log.warn(
          { traceId: trace.id, streamStatus: status, httpStatus: 200, errorName: error?.name },
          'Chat NDJSON stream ended with error',
        )
      }
      if (status === 409) return finish(409, { code: 'shopping-stale' })
      trace.event('chat.finish', {
        outcome: 'error',
        statusCode: status,
        streamed: Boolean(stream),
        errorName: error.name,
        elapsedMs: Math.round(performance.now() - begin),
      })
      if (status === 504) return finish(504, { code: 'chat-timeout' })
      if (status === 429 || status === 503)
        return finish(429, { code: 'model-busy' }, extractRetryAfterSeconds(error))
      return finish(503, { code: 'chat-unavailable' })
    } finally {
      reply.raw.removeListener('close', onClose)
      request.raw.socket.removeListener('close', onClose)
      active.delete(recipient)
    }
  })
}
