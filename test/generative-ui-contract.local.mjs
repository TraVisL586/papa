import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  calendarDiffWidget,
  proposeCreateCalendarDiffWidget,
} from '../src/backend/modules/appointments/calendar-widget.ts'
import { appointmentWidgets } from '../src/backend/modules/appointments/appointment-widgets.ts'
import {
  AgentTurnPayloadSchema,
  GenerativeWidgetSchema,
  HitlActionSchema,
  NdjsonWidgetEventSchema,
  SseEventSchema,
  WIDGET_TYPES,
  WidgetIntentPlanSchema,
} from '../src/shared/generative-ui.ts'

const exampleFiles = [
  '../docs/examples/generative-ui/01-workshop-checkout-with-budget.json',
  '../docs/examples/generative-ui/02-workshop-proactive-schedule-conflict.json',
  '../docs/examples/generative-ui/03-shopping-abby-cart-spend-check.json',
  '../docs/examples/generative-ui/04-personal-appointment-ride-sim.json',
]

test('Calendar diff summarizes a read-only grant without exposing an enabled write action', () => {
  const caseId = '2d8f0a11-4b22-4c33-9d44-112233445501'
  const event = {
    title: 'Hẹn thử',
    location: 'Q.1',
    startAt: '2026-12-07T09:00:00+07:00',
    endAt: '2026-12-07T10:00:00+07:00',
  }
  const draft = {
    title: event.title,
    location: event.location,
    start: '2026-12-07T09:00',
    end: '2026-12-07T11:00',
  }
  const basis = { caseId, version: 9, etag: '"calendar-etag"', event, draft, canWrite: false }
  const update = GenerativeWidgetSchema.parse(calendarDiffWidget({ ...basis, operation: 'update' }))
  assert.deepEqual(update.data.changedFields, ['endAt'])
  assert.equal(update.hitlActions[0].guardCode, 'WRITE_PERMISSION_REQUIRED')
  assert.equal(update.hitlActions[0].disabled, true)
  assert.equal(update.hitlActions[0].request.body.endAt, '2026-12-07T04:00:00.000Z')
  const cancel = GenerativeWidgetSchema.parse(
    calendarDiffWidget({ ...basis, canWrite: true, operation: 'cancel' }),
  )
  assert.equal(cancel.data.after, null)
  assert.deepEqual(cancel.hitlActions[0].request.body, {
    action: 'cancel',
    confirm: true,
    caseId,
    etag: basis.etag,
  })
})
function loadJson(relativePath) {
  const path = fileURLToPath(new URL(relativePath, import.meta.url))
  return JSON.parse(readFileSync(path, 'utf8'))
}

const extraWidgetFixtures = [
  {
    id: 'finance:spending',
    type: 'finance.spending_breakdown',
    domain: 'finance',
    source: 'simulated',
    version: 1,
    title: 'Các khoản chi lớn trong 30 ngày',
    data: {
      fromDate: '2026-11-01',
      through: '2026-11-30',
      totalVnd: 2_000_000,
      groupCount: 1,
      groups: [{ label: 'Tiền nhà', amountVnd: 2_000_000, count: 2 }],
    },
  },
  {
    id: 'finance:overview',
    type: 'finance.wallet_overview',
    domain: 'finance',
    source: 'simulated',
    version: 1,
    title: 'Ví và thu chi 30 ngày',
    data: {
      balanceVnd: 1_000_000,
      pendingIncomingVnd: 200_000,
      fromDate: '2026-11-01',
      through: '2026-11-30',
      postedCount: 2,
      incomeVnd: 3_000_000,
      expenseVnd: 2_000_000,
      netVnd: 1_000_000,
    },
  },
  {
    id: 'w_ws_suggestions_fixture',
    type: 'workshop.event_suggestions',
    domain: 'workshop',
    source: 'sandbox',
    sourceDetail: 'Pretix Test Mode · papa-demo',
    version: 1,
    title: 'Workshop phù hợp cuối tuần này',
    caseRef: {
      caseKind: 'workshop',
      caseId: '2d8f0a11-4b22-4c33-9d44-112233445501',
      path: '/workshop',
    },
    data: {
      cachedAt: '2026-11-28T21:00:00+07:00',
      querySummary: 'Workshop Pretix Test Mode',
      events: [
        {
          slug: 'latte-art-cuoi-tuan',
          name: 'Workshop Latte Art cuối tuần',
          location: 'Quận 1, TP. Hồ Chí Minh',
          startsAt: '2026-12-07T09:00:00+07:00',
          endsAt: '2026-12-07T11:30:00+07:00',
          defaultPriceVnd: 180000,
          currency: 'VND',
          available: true,
          availableNumber: 2,
          registrable: true,
          calendarFit: {
            status: 'free',
            conflictTitle: null,
            freeWindowText: 'Trống sáng Chủ nhật (08:30–12:00)',
            calendarSource: 'live',
          },
          walletFit: 'enough',
        },
      ],
    },
    hitlActions: [
      {
        id: 'ws-select-event',
        kind: 'chat_prompt',
        label: 'Chọn workshop này để chốt vé',
        variant: 'primary',
        icon: 'ticket',
        disabled: false,
        prompt: 'Chốt vé Workshop latte-art-cuoi-tuan',
        mode: 'send',
      },
    ],
  },
  {
    id: 'w_ws_result_fixture',
    type: 'workshop.registration_result',
    domain: 'workshop',
    source: 'sandbox',
    sourceDetail: 'Pretix Test Mode · papa-demo',
    version: 1,
    title: 'Đã giữ chỗ thử Workshop',
    caseRef: {
      caseKind: 'workshop',
      caseId: '4a91c220-8e14-4d02-9b11-334455667702',
      path: '/workshop/4a91c220-8e14-4d02-9b11-334455667702',
    },
    data: {
      registrationId: '4a91c220-8e14-4d02-9b11-334455667702',
      eventSlug: 'brownie-ws',
      eventName: 'Workshop Làm Brownie tại Quận 3',
      eventLocation: 'Quận 3, TP. Hồ Chí Minh',
      startsAt: '2026-12-05T09:00:00+07:00',
      endsAt: '2026-12-05T11:30:00+07:00',
      itemName: 'Vé tiêu chuẩn (Test Mode)',
      amountVnd: 150000,
      currency: 'VND',
      pretixOrderCode: 'PTX-9042A',
      pretixStatus: 'n',
      status: 'pending_payment',
      attendeeName: 'Nguyễn Minh Anh',
      attendeeEmail: 'minhanh.demo@example.org',
      calendarSynced: false,
      createdAt: '2026-11-28T21:11:00+07:00',
    },
    hitlActions: [
      {
        id: 'ws-pay-stripe',
        kind: 'api',
        label: 'Thanh toán thử Stripe',
        variant: 'primary',
        icon: 'wallet',
        disabled: false,
        request: {
          method: 'POST',
          endpoint: '/api/payments/checkout',
          body: {
            mode: 'workshop',
            registrationId: '4a91c220-8e14-4d02-9b11-334455667702',
          },
          sessionBound: true,
        },
        onSuccess: {
          kind: 'redirect_external',
          successMessage: 'Đang mở Stripe Checkout Test Mode.',
        },
        onConflict: 'reload_widget',
      },
      {
        id: 'ws-open-detail',
        kind: 'navigate',
        label: 'Mở hồ sơ đăng ký →',
        variant: 'secondary',
        icon: 'arrow',
        disabled: false,
        href: '/workshop/4a91c220-8e14-4d02-9b11-334455667702',
        external: false,
      },
    ],
  },
  {
    id: 'w_fin_repayment_fixture',
    type: 'finance.repayment_card',
    domain: 'finance',
    source: 'simulated',
    sourceDetail: 'Sổ giao dịch thử theo phiên',
    version: 5,
    title: 'Đối soát khoản ứng tiền nhóm',
    subtitle: 'Đã khớp 200.000 ₫ · Còn thiếu 200.000 ₫',
    caseRef: {
      caseKind: 'repayment',
      caseId: '5b8c9d01-1122-4a33-8b44-998877665501',
      path: '/tai-chinh/doi-soat/5b8c9d01-1122-4a33-8b44-998877665501',
    },
    proactive: {
      whyNow: 'Đã qua mốc rà 72 giờ nhưng còn 200.000 ₫ chưa xác nhận hoàn đủ.',
      urgency: 'attention',
      trigger: 'repayment_milestone',
      expiresAt: null,
    },
    data: {
      caseId: '5b8c9d01-1122-4a33-8b44-998877665501',
      kind: 'group',
      status: 'missing',
      currency: 'VND',
      advance: {
        label: 'Ứng trước bữa ăn nhóm 3 người',
        amountVnd: 600000,
        occurredAt: '2026-11-25T12:00:00+07:00',
      },
      expectedVnd: 400000,
      receivedVnd: 200000,
      remainingVnd: 200000,
      dueAt: '2026-11-28T12:00:00+07:00',
      reviewReason: 'Rà tự động sau 72 giờ kể từ giao dịch ứng trước',
      participants: [
        { label: 'Lan', expectedVnd: 200000, receivedVnd: 200000, status: 'settled' },
        { label: 'Minh', expectedVnd: 200000, receivedVnd: 0, status: 'unpaid' },
      ],
      matchedTransactions: [
        {
          id: 'tx-lan-200k',
          amountVnd: 200000,
          occurredAt: '2026-11-25T18:30:00+07:00',
          senderLabel: 'Lan',
          reference: 'GRP-600K-LAN',
          reason: 'Khớp đúng mã tham chiếu hồ sơ',
        },
      ],
      needsReviewTransactions: [
        {
          id: 'tx-unknown-200k',
          amountVnd: 200000,
          occurredAt: '2026-11-26T09:15:00+07:00',
          senderLabel: 'Chuyển khoản ẩn danh',
          reason: 'Trùng số tiền 200.000 ₫ nhưng thiếu mã tham chiếu để tự ghép',
        },
      ],
      pendingTransactionsCount: 0,
      messageDraft:
        'Minh (200.000 ₫) ơi, bạn kiểm tra giúp phần chuyển lại cho bữa ăn nhóm. Nếu đã chuyển, gửi mình mã giao dịch để đối chiếu nhé.',
    },
    hitlActions: [
      {
        id: 'rep-settled',
        kind: 'api',
        label: 'Đã nhận đủ',
        variant: 'primary',
        icon: 'check',
        disabled: false,
        request: {
          method: 'POST',
          endpoint: '/api/repayments/5b8c9d01-1122-4a33-8b44-998877665501/decision',
          body: { action: 'settled' },
          versionField: 'revision',
          expectedVersion: 5,
          sessionBound: true,
        },
        onSuccess: {
          kind: 'patch_widget',
          successMessage: 'Đã chốt hoàn đủ và dừng nhắc hồ sơ này.',
        },
        onConflict: 'reload_widget',
      },
      {
        id: 'rep-later',
        kind: 'api',
        label: 'Nhắc sau',
        variant: 'secondary',
        icon: 'clock',
        disabled: false,
        request: {
          method: 'POST',
          endpoint: '/api/repayments/5b8c9d01-1122-4a33-8b44-998877665501/decision',
          body: { action: 'later' },
          versionField: 'revision',
          expectedVersion: 5,
          sessionBound: true,
        },
        onSuccess: {
          kind: 'patch_widget',
          successMessage: 'Mình sẽ rà lại sau 24 giờ.',
        },
        onConflict: 'reload_widget',
      },
    ],
  },
  {
    id: 'w_personal_schedule_fixture',
    type: 'personal.schedule_overview',
    domain: 'personal',
    source: 'live',
    sourceDetail: 'Google Calendar',
    version: 1,
    title: 'Lịch trình · Cuối tuần này',
    subtitle: '1 sự kiện · Google Calendar',
    data: {
      rangeLabel: 'Cuối tuần này',
      calendarSource: 'google',
      totalCount: 1,
      freeSummary: 'Đã có lịch lúc 14:00–15:00; các khung giờ còn lại hiện đang trống.',
      events: [
        {
          id: '7a1f4c90-2b3e-4d5a-9c10-8e2f3a4b5c6d',
          caseId: '7a1f4c90-2b3e-4d5a-9c10-8e2f3a4b5c6d',
          title: 'Họp nhóm online',
          status: 'online',
          source: 'google',
          startAt: '2026-12-05T14:00:00+07:00',
          endAt: '2026-12-05T15:00:00+07:00',
          location: null,
          joinUrl: 'https://meet.google.com/abc-defg-hij',
          editable: true,
          casePath: '/ca-nhan/cuoc-hen/7a1f4c90-2b3e-4d5a-9c10-8e2f3a4b5c6d',
        },
      ],
    },
    hitlActions: [
      {
        id: 'schedule-create-event',
        kind: 'chat_prompt',
        label: 'Tạo lịch mới',
        variant: 'primary',
        icon: 'calendar',
        disabled: false,
        prompt: 'Tạo lịch ',
        mode: 'prefill',
      },
      {
        id: 'schedule-open-calendar',
        kind: 'navigate',
        label: 'Mở lịch Cá nhân',
        variant: 'ghost',
        icon: 'arrow',
        disabled: false,
        href: '/ca-nhan',
        external: false,
      },
    ],
  },
]

extraWidgetFixtures.push({
  id: 'shopping-product-suggestions',
  type: 'shopping.product_suggestions',
  domain: 'shopping',
  version: 1,
  title: 'Kết quả tra sản phẩm Abby',
  source: 'live',
  data: {
    products: [
      {
        name: 'Set brownie',
        sku: 'B42',
        url: 'https://abby.vn/',
        priceVnd: null,
        online: null,
        proposedQuantity: null,
        stock: [],
        stockUpdatedAt: null,
      },
    ],
    market: [],
  },
})

extraWidgetFixtures.push({
  id: 'w_personal_ride_fixture',
  type: 'personal.ride_progress',
  domain: 'personal',
  source: 'sandbox',
  sourceDetail: 'Đặt xe',
  version: 2,
  title: 'Chuyến xe của bạn',
  subtitle: 'Gặp đối tác tại Nhà Văn hóa Thanh Niên',
  caseRef: {
    caseKind: 'appointment',
    caseId: '2d8f0a11-4b22-4c33-9d44-112233445501',
    path: '/ca-nhan/cuoc-hen/2d8f0a11-4b22-4c33-9d44-112233445501',
  },
  data: {
    caseId: '2d8f0a11-4b22-4c33-9d44-112233445501',
    eventTitle: 'Gặp đối tác tại Nhà Văn hóa Thanh Niên',
    rideStatus: 'confirmed-simulation',
    decidedAt: '2026-12-02T09:00:00+07:00',
    pickupMinutes: 5,
    originLabel: 'Nhà riêng',
    destinationLabel: 'Nhà Văn hóa Thanh Niên, Quận 1, TP.HCM',
    directionsUrl: 'https://maps.google.com/?q=Nhà Văn hóa Thanh Niên',
    steps: [
      { key: 'confirmed', label: 'Đã xác nhận', state: 'current' },
      { key: 'arriving', label: 'Xe đang đến', state: 'upcoming' },
      { key: 'arrived', label: 'Xe đã đến điểm đón', state: 'upcoming' },
    ],
    trialDisclaimer: 'Thời gian đón và tiến trình chuyến xe được cập nhật trực tiếp trên PAPA.',
  },
  hitlActions: [],
})

test('all 4 canonical JSON examples and extra fixtures cover every registered widget type', () => {
  const seenTypes = new Set()
  for (const file of exampleFiles) {
    const raw = loadJson(file)
    const parsed = AgentTurnPayloadSchema.parse(raw)
    assert.equal(parsed.schemaVersion, 2)
    assert.ok(parsed.widgets.length >= 1 && parsed.widgets.length <= 3)
    for (const widget of parsed.widgets) {
      seenTypes.add(widget.type)
    }
  }
  for (const fixture of extraWidgetFixtures) {
    const parsed = GenerativeWidgetSchema.parse(fixture)
    seenTypes.add(parsed.type)
  }
  assert.deepEqual([...seenTypes].sort(), [...WIDGET_TYPES].sort())
})

test('NDJSON widget events and all 6 SSE event types strictly parse', () => {
  const samplePayload = AgentTurnPayloadSchema.parse(loadJson(exampleFiles[0]))
  const turnId = samplePayload.turnId

  const ndjsonEvents = [
    {
      type: 'widget',
      turnId,
      widget: samplePayload.widgets[0],
    },
    {
      type: 'widget-patch',
      turnId,
      widgetId: samplePayload.widgets[0].id,
      patch: {
        version: 2,
        data: { calendarWriteEligible: false },
      },
    },
  ]
  for (const event of ndjsonEvents) {
    const parsed = NdjsonWidgetEventSchema.parse(event)
    assert.equal(parsed.turnId, turnId)
  }

  const sseEvents = [
    {
      type: 'status',
      turnId,
      seq: 0,
      phase: 'hydrating',
      label: 'Đang kiểm tra vé Pretix và số dư ví thử…',
      activeDomains: ['workshop', 'finance'],
    },
    {
      type: 'widget',
      turnId,
      seq: 1,
      widget: samplePayload.widgets[0],
    },
    {
      type: 'widget_patch',
      turnId,
      seq: 2,
      widgetId: samplePayload.widgets[0].id,
      patch: {
        version: 2,
        data: { calendarWriteEligible: false },
      },
    },
    {
      type: 'text_delta',
      turnId,
      seq: 3,
      delta: 'Mình đã chuẩn bị phiếu chốt vé Workshop Gốm thủ công Quận 2.',
    },
    {
      type: 'done',
      turnId,
      seq: 4,
      payload: samplePayload,
      latencyMs: {
        total: 920,
        firstWidgetMs: 185,
        firstTextMs: 520,
      },
      usage: {
        inputTokens: 410,
        outputTokens: 112,
      },
    },
    {
      type: 'error',
      turnId,
      seq: 5,
      code: 'MODEL_BUSY',
      message: 'PAPA đang quá tải nhẹ. Bạn thử lại sau vài giây nhé.',
      retryable: true,
      retryAfterSec: 4,
    },
  ]
  for (const event of sseEvents) {
    const parsed = SseEventSchema.parse(event)
    assert.equal(parsed.turnId, turnId)
  }
})

test('WidgetIntentPlanSchema accepts lightweight plan and rejects oversized or unknown plans', () => {
  const valid = WidgetIntentPlanSchema.parse({
    route: 'multi',
    widgets: [
      {
        type: 'workshop.ticket_confirm',
        refId: 'gom-thu-cong-q2',
        crossCheckFinance: true,
      },
      {
        type: 'finance.budget_bar',
      },
    ],
    needsNarration: true,
  })
  assert.equal(valid.widgets.length, 2)

  assert.throws(() =>
    WidgetIntentPlanSchema.parse({
      route: 'multi',
      widgets: [
        { type: 'workshop.event_suggestions' },
        { type: 'workshop.ticket_confirm' },
        { type: 'finance.budget_bar' },
        { type: 'personal.calendar_diff' },
      ],
    }),
  )

  assert.throws(() =>
    WidgetIntentPlanSchema.parse({
      route: 'workshop',
      widgets: [{ type: 'workshop.raw_html' }],
    }),
  )
})

test('negative security & Guardian invariants reject unsafe or incomplete payloads', () => {
  assert.throws(() =>
    HitlActionSchema.parse({
      id: 'bad-disabled',
      kind: 'api',
      label: 'Xác nhận',
      variant: 'primary',
      disabled: true,
      guardCode: 'WRITE_PERMISSION_REQUIRED',
      request: {
        method: 'POST',
        endpoint: '/api/appointments/calendar/change',
        body: {},
        sessionBound: true,
      },
      onSuccess: { kind: 'patch_widget' },
    }),
  )

  for (const badEndpoint of [
    'https://evil.example/pay',
    '/admin/reset',
    '//evil.example/api/pay',
  ]) {
    assert.throws(() =>
      HitlActionSchema.parse({
        id: 'bad-endpoint',
        kind: 'api',
        label: 'Thanh toán',
        variant: 'primary',
        disabled: false,
        request: {
          method: 'POST',
          endpoint: badEndpoint,
          body: {},
          sessionBound: true,
        },
        onSuccess: { kind: 'patch_widget' },
      }),
    )
  }

  for (const badHref of [
    'javascript:alert(1)',
    '//evil.example/phish',
    'http://insecure.example/x',
  ]) {
    assert.throws(() =>
      HitlActionSchema.parse({
        id: 'bad-href',
        kind: 'navigate',
        label: 'Mở trang',
        variant: 'secondary',
        disabled: false,
        href: badHref,
        external: badHref.startsWith('http'),
      }),
    )
  }

  const baseBudget = structuredClone(loadJson(exampleFiles[0]))
  baseBudget.widgets[1].data.itemCostVnd = 449999.5
  assert.throws(() => AgentTurnPayloadSchema.parse(baseBudget))
})

test('proposeCalendarEventDraft and buildPersonalCalendarDiffWidget enforce calendar/change & practice contracts', async () => {
  const { proposeCalendarEventDraft } =
    await import('../src/backend/modules/agent/tools/propose-calendar-event.mjs')
  const { buildPersonalCalendarDiffWidget } =
    await import('../src/backend/modules/workshop/widgets.mjs')
  const caseId = '2d8f0a11-4b22-4c33-9d44-112233445501'
  const requestId = '3e9f0b22-5c33-4d44-8e55-223344556602'
  const etag = '"v-etag-1"'

  // 1. Workshop cancel must emit action='cancel' (never 'delete') and empty changedFields
  const workshopCancel = GenerativeWidgetSchema.parse(
    buildPersonalCalendarDiffWidget({
      operation: 'cancel',
      caseId,
      etag,
      canWriteCalendar: true,
      before: {
        title: 'Workshop Nến Thơm',
        startAt: '2026-12-08T09:00:00+07:00',
        endAt: '2026-12-08T11:00:00+07:00',
        location: 'Quận 3',
      },
      after: null,
    }),
  )
  assert.equal(workshopCancel.hitlActions[0].kind, 'api')
  assert.equal(workshopCancel.hitlActions[0].request.body.action, 'cancel')
  assert.deepEqual(workshopCancel.data.changedFields, [])

  // 2. Practice create targets /api/appointments/calendar/practice cleanly
  const practiceCreate = GenerativeWidgetSchema.parse(
    await proposeCalendarEventDraft({
      operation: 'create',
      usePractice: true,
      canWriteCalendar: false,
      requestId,
      online: true,
      after: {
        title: 'Học nhóm online',
        startAt: '2026-12-09T09:00:00+07:00',
        endAt: '2026-12-09T10:30:00+07:00',
        location: '',
      },
    }),
  )
  assert.equal(practiceCreate.source, 'live')
  assert.equal(practiceCreate.data.after?.online, true)
  assert.equal(practiceCreate.data.changedFields.includes('online'), true)
  assert.equal(practiceCreate.hitlActions[0].kind, 'api')
  assert.equal(practiceCreate.hitlActions[0].disabled, false)
  assert.equal(
    practiceCreate.hitlActions[0].request.endpoint,
    '/api/appointments/calendar/practice',
  )
  assert.equal(practiceCreate.hitlActions[0].request.body.online, true)
  assert.equal(practiceCreate.hitlActions[0].request.body.requestId, requestId)

  // 3. Proactive conflict detection warns when another event overlaps, without self-colliding on caseId
  const conflictingProposal = GenerativeWidgetSchema.parse(
    await proposeCalendarEventDraft({
      operation: 'update',
      pool: {
        async query() {
          return { rows: [] }
        },
      },
      recipient: 'u-propose',
      caseId,
      etag,
      canWriteCalendar: false,
      event: {
        id: 'gcal-self',
        title: 'Họp dự án',
        startAt: '2026-12-10T09:00:00+07:00',
        endAt: '2026-12-10T10:00:00+07:00',
        location: 'Q.1',
      },
      draft: {
        title: 'Họp dự án',
        start: '2026-12-10T14:00',
        end: '2026-12-10T15:00',
        location: 'Q.1',
      },
      externalEvents: [
        {
          id: 'gcal-self',
          casePath: `/ca-nhan/cuoc-hen/${caseId}`,
          title: 'Họp dự án',
          status: 'in-person',
          source: 'google',
          startAt: '2026-12-10T09:00:00+07:00',
          endAt: '2026-12-10T10:00:00+07:00',
          location: 'Q.1',
        },
        {
          id: 'gcal-other',
          title: 'Hẹn nha sĩ',
          status: 'in-person',
          source: 'google',
          startAt: '2026-12-10T14:30:00+07:00',
          endAt: '2026-12-10T15:30:00+07:00',
          location: 'Q.3',
        },
      ],
    }),
  )
  assert.match(conflictingProposal.proactive?.whyNow ?? '', /Hẹn nha sĩ/)
  assert.notEqual(conflictingProposal.subtitle, conflictingProposal.proactive?.whyNow)
  assert.equal(conflictingProposal.proactive?.urgency, 'urgent')
  assert.equal(conflictingProposal.hitlActions[0].disabled, true)
  assert.equal(conflictingProposal.hitlActions[0].guardCode, 'WRITE_PERMISSION_REQUIRED')
  assert.equal(conflictingProposal.hitlActions[1]?.kind, 'oauth_connect')

  // 4. In-app practice update and cancel target /api/appointments/calendar/practice with enabled HITL action
  const practiceUpdate = GenerativeWidgetSchema.parse(
    await proposeCalendarEventDraft({
      operation: 'update',
      usePractice: true,
      canWriteCalendar: false,
      caseId,
      etag: 'practice-v2',
      event: {
        id: 'practice-1',
        title: 'Đi khám răng',
        startAt: '2026-12-11T09:00:00+07:00',
        endAt: '2026-12-11T10:00:00+07:00',
        location: 'Quận 3',
      },
      draft: {
        title: 'Đi khám răng',
        start: '2026-12-11T10:15',
        end: '2026-12-11T11:15',
        location: 'Quận 3',
      },
      recipient: 'u-practice',
      externalEvents: [
        {
          id: 'practice-prev',
          title: 'Họp giao ban',
          status: 'in-person',
          source: 'sample',
          practice: true,
          startAt: '2026-12-11T09:00:00+07:00',
          endAt: '2026-12-11T10:00:00+07:00',
          location: 'Quận 1',
        },
      ],
    }),
  )
  assert.equal(practiceUpdate.source, 'live')
  assert.equal(practiceUpdate.sourceDetail, 'Lịch PAPA')
  assert.equal(practiceUpdate.data.notifyAttendeesWarning, false)
  assert.equal(practiceUpdate.hitlActions[0].disabled, false)
  assert.equal(
    practiceUpdate.hitlActions[0].request.endpoint,
    '/api/appointments/calendar/practice',
  )
  assert.equal(practiceUpdate.hitlActions[0].request.body.action, 'update')
  assert.equal(practiceUpdate.hitlActions[0].request.body.etag, 'practice-v2')
  assert.match(practiceUpdate.proactive?.whyNow ?? '', /cuộc hẹn này/)
  assert.doesNotMatch(practiceUpdate.proactive?.whyNow ?? '', /workshop/i)

  const practiceCancel = GenerativeWidgetSchema.parse(
    calendarDiffWidget({
      caseId,
      version: 2,
      etag: 'practice-v2',
      usePractice: true,
      canWrite: false,
      operation: 'cancel',
      event: {
        title: 'Đi khám răng',
        location: 'Quận 3',
        startAt: '2026-12-11T09:00:00+07:00',
        endAt: '2026-12-11T10:00:00+07:00',
      },
    }),
  )
  assert.equal(practiceCancel.source, 'live')
  assert.equal(practiceCancel.data.after, null)
  assert.equal(practiceCancel.hitlActions[0].disabled, false)
  assert.equal(
    practiceCancel.hitlActions[0].request.endpoint,
    '/api/appointments/calendar/practice',
  )
  assert.deepEqual(practiceCancel.hitlActions[0].request.body, {
    action: 'cancel',
    confirm: true,
    caseId,
    etag: 'practice-v2',
  })
})

test('WidgetRegistry renders concrete UI (not fallback placeholder) for personal.event_detail, personal.schedule_overview, and personal.calendar_diff', async (t) => {
  const { createServer } = await import('vite')
  const React = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    logLevel: 'silent',
  })
  t.after(() => server.close())

  const { WidgetRegistry } = await server.ssrLoadModule('/src/shared/genui/WidgetRegistry.tsx')
  const eventDetailTurn = loadJson(exampleFiles[3])
  const scheduleWidget = extraWidgetFixtures.find((w) => w.type === 'personal.schedule_overview')
  assert.ok(scheduleWidget)

  const detailHtml = renderToStaticMarkup(
    React.createElement(WidgetRegistry, { widgets: eventDetailTurn.widgets }),
  )
  assert.doesNotMatch(detailHtml, /Dữ liệu hiển thị đang cập nhật/)
  assert.match(detailHtml, /Gặp đối tác tại Nhà Văn hóa Thanh Niên/)
  assert.match(detailHtml, /Nhà Văn hóa Thanh Niên, Quận 1, TP\. (?:Hồ Chí Minh|HCM)/)
  assert.match(detailHtml, /Đổi giờ/)

  const scheduleHtml = renderToStaticMarkup(
    React.createElement(WidgetRegistry, { widgets: [scheduleWidget] }),
  )
  assert.doesNotMatch(scheduleHtml, /Dữ liệu hiển thị đang cập nhật/)
  assert.match(scheduleHtml, /Họp nhóm online/)
  assert.match(scheduleHtml, /Tạo lịch mới/)

  const createWidget = GenerativeWidgetSchema.parse(
    await proposeCreateCalendarDiffWidget({
      draft: {
        title: 'Đi học sáng mai',
        start: '2026-12-11T07:00',
        end: '2026-12-11T11:00',
        location: 'Quận 1',
      },
      usePractice: true,
      canWrite: false,
    }),
  )
  const createHtml = renderToStaticMarkup(
    React.createElement(WidgetRegistry, { widgets: [createWidget] }),
  )
  assert.match(createHtml, /Bản nháp mới/)
  assert.match(createHtml, /Đi học sáng mai/)
  assert.match(createHtml, /Lưu trực tiếp trên Lịch PAPA/)

  const localCancelWidget = GenerativeWidgetSchema.parse(
    calendarDiffWidget({
      caseId: '2d8f0a11-4b22-4c33-9d44-112233445501',
      version: 2,
      etag: 'practice-v2',
      usePractice: true,
      canWrite: false,
      operation: 'cancel',
      event: {
        title: 'Đi khám răng',
        location: 'Quận 3',
        startAt: '2026-12-11T09:00:00+07:00',
        endAt: '2026-12-11T10:00:00+07:00',
      },
    }),
  )
  assert.equal(localCancelWidget.source, 'live')
  assert.equal(localCancelWidget.sourceDetail, 'Lịch PAPA')
  const localCancelHtml = renderToStaticMarkup(
    React.createElement(WidgetRegistry, { widgets: [localCancelWidget] }),
  )
  assert.match(localCancelHtml, /Hủy cuộc hẹn này khỏi Lịch PAPA/)
  assert.match(localCancelHtml, /Lưu trực tiếp trên Lịch PAPA/)
  assert.doesNotMatch(localCancelHtml, /Google Calendar/)

  const googleCancelWidget = GenerativeWidgetSchema.parse(
    calendarDiffWidget({
      caseId: '2d8f0a11-4b22-4c33-9d44-112233445501',
      version: 2,
      etag: '"gcal-etag"',
      usePractice: false,
      canWrite: true,
      operation: 'cancel',
      event: {
        title: 'Họp Google',
        location: 'Quận 1',
        startAt: '2026-12-11T09:00:00+07:00',
        endAt: '2026-12-11T10:00:00+07:00',
      },
    }),
  )
  const googleCancelHtml = renderToStaticMarkup(
    React.createElement(WidgetRegistry, { widgets: [googleCancelWidget] }),
  )
  assert.match(googleCancelHtml, /Hủy cuộc hẹn này khỏi Google Calendar/)
  assert.match(googleCancelHtml, /Đã có quyền ghi Google Calendar/)

  const rideWidget = extraWidgetFixtures.find((w) => w.type === 'personal.ride_progress')
  assert.ok(rideWidget)
  const rideHtml = renderToStaticMarkup(
    React.createElement(WidgetRegistry, { widgets: [rideWidget] }),
  )
  assert.doesNotMatch(rideHtml, /Dữ liệu hiển thị đang cập nhật/)
  assert.match(rideHtml, /Chuyến xe của bạn/)
  assert.match(rideHtml, /Gặp đối tác tại Nhà Văn hóa Thanh Niên/)
  assert.match(rideHtml, /Thời gian đón và tiến trình chuyến xe được cập nhật trực tiếp trên PAPA/)

  const workshopSuggestFixture = extraWidgetFixtures.find(
    (w) => w.type === 'workshop.event_suggestions',
  )
  const workshopResultFixture = extraWidgetFixtures.find(
    (w) => w.type === 'workshop.registration_result',
  )
  const workshopConfirmTurn = loadJson(exampleFiles[0])
  const workshopSchedTurn = loadJson(exampleFiles[1])

  const wsSuggestHtml = renderToStaticMarkup(
    React.createElement(WidgetRegistry, { widgets: [workshopSuggestFixture] }),
  )
  assert.match(wsSuggestHtml, /Workshop Latte Art cuối tuần/)
  assert.match(wsSuggestHtml, /Chỉ còn 2 chỗ/)
  assert.match(wsSuggestHtml, /Xem &amp; đăng ký/)

  const wsConfirmHtml = renderToStaticMarkup(
    React.createElement(WidgetRegistry, { widgets: [workshopConfirmTurn.widgets[0]] }),
  )
  assert.match(wsConfirmHtml, /Workshop Gốm thủ công Quận 2/)
  assert.match(wsConfirmHtml, /gom-thu-cong-q2/)
  assert.match(wsConfirmHtml, /Điền sẵn người tham dự: Nguyễn Minh Anh/)

  const wsResultHtml = renderToStaticMarkup(
    React.createElement(WidgetRegistry, { widgets: [workshopResultFixture] }),
  )
  assert.match(wsResultHtml, /Workshop Làm Brownie tại Quận 3/)
  assert.match(wsResultHtml, /PTX-9042A/)
  assert.match(wsResultHtml, /Chờ thanh toán/)

  const wsSchedHtml = renderToStaticMarkup(
    React.createElement(WidgetRegistry, { widgets: [workshopSchedTurn.widgets[0]] }),
  )
  assert.match(wsSchedHtml, /Workshop Làm Brownie tại Quận 3/)
  assert.match(wsSchedHtml, /Trùng 30 phút/)
  assert.match(wsSchedHtml, /Gợi ý phương án/)
})

test('appointmentWidgets builds personal.ride_progress for ride decisions, alternative actions when declined, and overdue late-arrival fallback', () => {
  const now = Date.parse('2026-12-02T09:00:00+07:00')
  const caseId = '2d8f0a11-4b22-4c33-9d44-112233445599'
  const baseCase = {
    id: caseId,
    path: `/ca-nhan/cuoc-hen/${caseId}`,
    version: 3,
    origin: { label: 'Quận 1' },
    destination: { label: 'Nhà Văn hóa Thanh Niên, Quận 1, TP.HCM' },
    choiceExpiresAt: new Date(now + 10 * 60_000).toISOString(),
    plan: {
      kind: 'travel',
      choices: ['self', 'ride', 'other'],
      leaveAt: new Date(now + 10 * 60_000).toISOString(),
      etaMinutes: 25,
      directionsUrl: 'https://maps.google.com/?q=Nhà Văn hóa Thanh Niên',
      ride: { label: 'Xe đặt qua ứng dụng', pickupMinutes: 5 },
    },
    event: {
      title: 'Gặp đối tác tại Nhà Văn hóa Thanh Niên',
      status: 'in-person',
      source: 'sample',
      startAt: new Date(now + 40 * 60_000).toISOString(),
      endAt: new Date(now + 100 * 60_000).toISOString(),
      location: 'Nhà Văn hóa Thanh Niên, Quận 1, TP.HCM',
    },
  }

  const [declinedWidget] = appointmentWidgets(
    { ...baseCase, callStatus: 'declined', decision: null },
    now,
  )
  assert.equal(declinedWidget.type, 'personal.event_detail')
  assert.deepEqual(
    declinedWidget.hitlActions.map((a) => a.label),
    ['Đặt xe', 'Tự đi', 'Tìm phương án khác', 'Xem tuyến'],
  )

  const [overdueWidget] = appointmentWidgets(
    {
      ...baseCase,
      departureNoticeAt: new Date(now - 60_000).toISOString(),
      choiceExpiresAt: new Date(now - 60_000).toISOString(),
      plan: {
        ...baseCase.plan,
        leaveAt: new Date(now - 60_000).toISOString(),
      },
      decision: null,
    },
    now,
  )
  assert.equal(overdueWidget.type, 'personal.event_detail')
  assert.equal(overdueWidget.proactive?.urgency, 'urgent')
  assert.equal(overdueWidget.data.noticeTitle, 'Đã quá giờ nên xuất phát · Có thể đến trễ')
  assert.deepEqual(
    overdueWidget.hitlActions.map((a) => a.label),
    ['Soạn tin báo đến muộn', 'Tìm phương án khác', 'Xem tuyến đi gấp', 'Đã tự xử lý'],
  )

  const [rideCard] = appointmentWidgets(
    {
      ...baseCase,
      decision: {
        action: 'ride',
        decidedAt: new Date(now).toISOString(),
        rideStatus: 'confirmed-simulation',
      },
    },
    now,
  )
  assert.equal(rideCard.type, 'personal.ride_progress')
  assert.deepEqual(
    rideCard.hitlActions.map((a) => a.label),
    ['Đổi sang Tự đi', 'Hủy chuyến xe', 'Xem tuyến', 'Tìm phương án khác'],
  )
})
