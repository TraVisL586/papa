/* eslint-disable @typescript-eslint/no-unused-expressions */
;async (page) => {
  const check = (ok, message) => {
    if (!ok) throw Error(message)
  }
  const origin = new URL(page.url()).origin
  const nowMs = Date.now()
  const ackCaseId = '992acab0-22ae-4093-8ae8-b9d16d2f3e3d'
  const ackConfirmationId = '6d38b1a9-7a0d-4f6a-81e3-3cc52e5c2c01'
  const rideCaseId = 'b4c2d1e0-1122-4333-8444-556677889900'
  const rideConfirmationId = 'a18f2b0d-4361-4d8e-9b70-0d1c2e3f4a55'
  const declineCaseId = 'c7e3f1a2-3344-4555-8666-778899001122'
  const micErrorCaseId = 'd9a4c3b1-5566-4777-8888-9900aabbccdd'

  let activeCase = null
  let activeConfirmationId = ''
  let voiceRequests = []
  let decisionRequests = []
  let callResponseRequests = []

  await page.unrouteAll()
  await page.route(
    (url) => url.pathname === '/api/appointments/attention',
    (route) =>
      route.fulfill({
        status: 200,
        json: { items: activeCase ? [activeCase] : [], nextCheckMs: 2000 },
      }),
  )
  await page.route(
    (url) => /\/api\/appointments\/cases\/[^/]+\/voice$/.test(url.pathname),
    async (route) => {
      const body = route.request().postDataJSON() ?? {}
      voiceRequests.push(body)
      if (!activeCase || body.version !== activeCase.version || body.invitation !== true) {
        return route.fulfill({ status: 409, json: activeCase ?? {} })
      }
      activeCase = {
        ...activeCase,
        callStatus: 'answered',
        callStatusAt: new Date().toISOString(),
      }
      return route.fulfill({
        status: 200,
        json: {
          token: 'test-live-token',
          model: 'test-model',
          confirmationId: activeConfirmationId,
          appointment: activeCase,
        },
      })
    },
  )
  const wireRideWidget = (item) => ({
    id: `personal:ride:${item.id}`,
    type: 'personal.ride_progress',
    domain: 'personal',
    source: 'sandbox',
    sourceDetail: 'Đặt xe',
    version: item.version,
    title: 'Chuyến xe của bạn',
    subtitle: item.event.title,
    caseRef: { caseKind: 'appointment', caseId: item.id, path: item.path },
    data: {
      caseId: item.id,
      eventTitle: item.event.title,
      rideStatus: 'confirmed-simulation',
      decidedAt: item.decision.decidedAt,
      pickupMinutes: item.plan?.ride?.pickupMinutes ?? 4,
      originLabel: 'Điểm xuất phát đã chọn',
      destinationLabel: item.event.location || item.event.title,
      directionsUrl: null,
      steps: [
        { key: 'confirmed', label: 'Đã xác nhận', state: 'current' },
        { key: 'arriving', label: 'Xe đang đến', state: 'upcoming' },
        { key: 'arrived', label: 'Xe đã đến điểm đón', state: 'upcoming' },
      ],
      trialDisclaimer: 'Thời gian đón và tiến trình chuyến xe được cập nhật trực tiếp trên PAPA.',
    },
    hitlActions: [
      {
        id: 'ride-switch-self',
        kind: 'api',
        label: 'Đổi sang Tự đi',
        variant: 'secondary',
        icon: 'check',
        disabled: false,
        request: {
          method: 'POST',
          endpoint: `/api/appointments/cases/${item.id}/decision`,
          body: { action: 'self', replace: true },
          versionField: 'version',
          expectedVersion: item.version,
          sessionBound: true,
        },
        onSuccess: { kind: 'replace_widget', successMessage: 'Đã chuyển sang phương án Tự đi.' },
        onConflict: 'reload_widget',
      },
      {
        id: 'ride-cancel',
        kind: 'api',
        label: 'Hủy chuyến xe',
        variant: 'danger',
        icon: 'alert',
        disabled: false,
        request: {
          method: 'POST',
          endpoint: `/api/appointments/cases/${item.id}/decision`,
          body: { action: 'cancel', replace: true },
          versionField: 'version',
          expectedVersion: item.version,
          sessionBound: true,
        },
        onSuccess: { kind: 'replace_widget', successMessage: 'Đã hủy chuyến xe.' },
        onConflict: 'reload_widget',
      },
    ],
  })

  const wireAlternativeDetailWidget = (item, noticeTitle, noticeBody) => ({
    id: `personal:event:${item.id}`,
    type: 'personal.event_detail',
    domain: 'personal',
    source: 'sandbox',
    sourceDetail: 'Lịch mẫu',
    version: item.version,
    title: item.event.title,
    subtitle: 'Lịch mẫu',
    caseRef: { caseKind: 'appointment', caseId: item.id, path: item.path },
    proactive: {
      whyNow: noticeBody,
      urgency: 'urgent',
      trigger: 'worker_schedule',
    },
    data: {
      caseId: item.id,
      eventTitle: item.event.title,
      eventStatus: 'in-person',
      calendarSource: 'sample',
      startAt: item.event.startAt,
      endAt: item.event.endAt,
      location: item.event.location || null,
      editable: false,
      noticeTitle,
      noticeBody,
    },
    hitlActions:
      item.decision?.action === 'self'
        ? [
            {
              id: 'event-find-alternative',
              kind: 'chat_prompt',
              label: 'Tìm phương án khác',
              variant: 'secondary',
              icon: 'arrow',
              disabled: false,
              prompt: 'Gợi ý thêm phương án khác cho cuộc hẹn này',
              mode: 'send',
              focusId: item.id,
            },
          ]
        : [
            {
              id: 'event-book-ride',
              kind: 'api',
              label: 'Đặt xe',
              variant: 'primary',
              icon: 'car',
              disabled: false,
              request: {
                method: 'POST',
                endpoint: `/api/appointments/cases/${item.id}/decision`,
                body: { action: 'ride' },
                versionField: 'version',
                expectedVersion: item.version,
                sessionBound: true,
              },
              onSuccess: { kind: 'replace_widget', successMessage: 'Đã xác nhận đặt xe.' },
              onConflict: 'reload_widget',
            },
            {
              id: 'event-choose-self',
              kind: 'api',
              label: 'Tự đi',
              variant: 'secondary',
              icon: 'check',
              disabled: false,
              request: {
                method: 'POST',
                endpoint: `/api/appointments/cases/${item.id}/decision`,
                body: { action: 'self' },
                versionField: 'version',
                expectedVersion: item.version,
                sessionBound: true,
              },
              onSuccess: { kind: 'replace_widget', successMessage: 'Đã ghi nhận bạn chọn Tự đi.' },
              onConflict: 'reload_widget',
            },
            {
              id: 'event-find-alternative',
              kind: 'chat_prompt',
              label: 'Tìm phương án khác',
              variant: 'secondary',
              icon: 'arrow',
              disabled: false,
              prompt: 'Mình không đặt xe cho cuộc hẹn này, gợi ý phương án khác giúp mình',
              mode: 'send',
              focusId: item.id,
            },
          ],
  })

  await page.route(
    (url) => /\/api\/appointments\/cases\/[^/]+\/call-response$/.test(url.pathname),
    async (route) => {
      const body = route.request().postDataJSON() ?? {}
      callResponseRequests.push(body)
      if (!activeCase || body.version !== activeCase.version || body.status !== 'declined') {
        return route.fulfill({ status: 409, json: activeCase ?? {} })
      }
      const declinedCase = {
        ...activeCase,
        callStatus: 'declined',
        callStatusAt: new Date().toISOString(),
      }
      activeCase = {
        ...declinedCase,
        widgets: [
          wireAlternativeDetailWidget(
            declinedCase,
            'Đã từ chối cuộc gọi · Xử lý qua chat',
            'Bạn có thể chọn Tự đi, Đặt xe trên thẻ hoặc nhắn PAPA tìm phương án khác.',
          ),
        ],
      }
      return route.fulfill({ status: 200, json: activeCase })
    },
  )
  await page.route(
    (url) => /\/api\/appointments\/cases\/[^/]+\/decision$/.test(url.pathname),
    async (route) => {
      const body = route.request().postDataJSON() ?? {}
      decisionRequests.push(body)
      const via = body.via ?? 'card'
      if (
        !activeCase ||
        body.version !== activeCase.version ||
        (via === 'voice' && body.confirmationId !== activeConfirmationId)
      ) {
        return route.fulfill({ status: 409, json: activeCase ?? {} })
      }
      const nextCase = {
        ...activeCase,
        version: activeCase.version + 1,
        decision: {
          action: body.action,
          detail: body.detail ?? '',
          decidedAt: new Date().toISOString(),
          via,
          ...(body.action === 'ride' ? { rideStatus: 'confirmed-simulation' } : {}),
        },
      }
      if (body.action === 'ride') {
        nextCase.widgets = [wireRideWidget(nextCase)]
      } else if (body.action === 'self') {
        nextCase.widgets = [
          wireAlternativeDetailWidget(
            nextCase,
            'Đã chọn Tự đi',
            'Bạn đã chọn tự di chuyển cho cuộc hẹn này.',
          ),
        ]
      }
      activeCase = nextCase
      return route.fulfill({ status: 200, json: activeCase })
    },
  )

  await page.addInitScript(() => {
    window.pending = []
    window.instructions = []
    window.demoActions = []
    window.deliver = () => {}
    window.addEventListener('papa-demo-appointment-action', (event) => {
      window.demoActions.push(event.detail)
    })
    window.WebSocket = class {
      static OPEN = 1
      readyState = 1
      bufferedAmount = 0
      constructor() {
        window.deliver = (packet) => this.onmessage?.({ data: JSON.stringify(packet) })
        setTimeout(() => {
          this.onopen?.()
          window.deliver({ setupComplete: {} })
        }, 0)
      }
      send(data) {
        const message = JSON.parse(data)
        if (message.toolResponse) {
          window.pending.push(
            ...message.toolResponse.functionResponses.map((item) => ({
              id: item.id,
              status: item.response.status,
            })),
          )
        }
        if (message.realtimeInput?.text) window.instructions.push(message.realtimeInput.text)
      }
      close() {}
    }
    window.__rejectMic = false
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async () => {
        if (window.__rejectMic) throw new DOMException('Permission denied', 'NotAllowedError')
        const context = new AudioContext()
        await context.resume()
        return context.createMediaStreamDestination().stream
      },
    })
  })

  const wire = (packet) => page.evaluate((event) => window.deliver(event), packet)
  const turn = (text, final, question) =>
    wire({
      serverContent: {
        ...(text ? { inputTranscription: { text, finished: final } } : {}),
        ...(question ? { outputTranscription: { text: question } } : {}),
        ...(final ? { turnComplete: true } : {}),
      },
    })
  const tool = (id, action) =>
    wire({ toolCall: { functionCalls: [{ id, name: 'suggest_decision', args: { action } }] } })
  const wait = (id) =>
    page.waitForFunction(
      (id) =>
        window.pending.some((item) => item.id === id && item.status === 'pending_confirmation'),
      id,
      { timeout: 3000 },
    )

  // 1. Main Chat Home proactive incoming call for an urgent online appointment -> acknowledge via voice.
  activeCase = {
    id: ackCaseId,
    path: '/ca-nhan/cuoc-hen/' + ackCaseId,
    version: 1,
    remindEnabled: true,
    remindedAt: new Date(nowMs - 5_000).toISOString(),
    urgentAt: new Date(nowMs - 2_000).toISOString(),
    voiceAvailable: true,
    callStatus: null,
    callStatusAt: null,
    ringUntil: new Date(nowMs + 30_000).toISOString(),
    choiceExpiresAt: null,
    departureNoticeAt: null,
    plan: {
      kind: 'online',
      choices: ['acknowledge', 'other'],
      reminderAt: new Date(nowMs - 5_000).toISOString(),
    },
    decision: null,
    event: {
      title: 'Họp nhóm online khẩn',
      status: 'online',
      source: 'sample',
      startAt: new Date(nowMs + 9 * 60_000).toISOString(),
      endAt: new Date(nowMs + 39 * 60_000).toISOString(),
      location: 'https://meet.example/room',
      preparation: {
        notes: 'Chuẩn bị chốt đầu việc tuần này.',
        joinUrl: 'https://meet.example/room',
      },
    },
  }
  activeConfirmationId = ackConfirmationId
  voiceRequests = []
  decisionRequests = []

  await page.goto(new URL('/', origin).href)
  const ackRinging = page.locator('dialog.call-dialog[open][data-ringing="true"]')
  await ackRinging.waitFor({ timeout: 15000 })
  await ackRinging.getByText('Họp nhóm online khẩn', { exact: true }).waitFor()
  await ackRinging.getByRole('button', { name: 'Nghe máy', exact: true }).click()

  const ackDialog = page.getByRole('dialog', { name: 'PAPA' })
  await ackDialog.getByText('Cuộc gọi đang diễn ra', { exact: true }).waitFor()
  check(
    voiceRequests.length === 1 && voiceRequests[0].invitation === true,
    'Answering urgent call did not send invitation voice handshake',
  )
  check(
    await page.evaluate(() => window.demoActions.some((a) => a.callStatus === 'answered')),
    'Answer did not dispatch Demo event',
  )

  const askAck = () =>
    turn('Mình xác nhận sẽ tham dự.', true, 'Bạn xác nhận tham dự cuộc hẹn này chứ?')
  await turn('Tôi không muốn đi nữa.', true, 'Bạn có muốn chuẩn bị gì thêm?')
  await page.waitForFunction(() =>
    window.instructions.some((text) => text.includes('bỏ cuộc hẹn này')),
  )
  check(
    (await ackDialog.getByText(/Bạn có muốn chuẩn bị gì thêm\?/).count()) === 0,
    'Ambiguous attendance displayed unrelated prompt',
  )

  await turn('Tôi chưa xác nhận tham dự đâu.', true, 'Mình đã hủy lịch hẹn này.')
  await turn('', true, 'Được, mình sẽ dừng ở đây.')
  check(
    (await page.evaluate(
      () => window.instructions.filter((text) => text.includes('mình sẽ dừng')).length,
    )) === 1,
    'Acknowledge refusal did not trigger safe stop',
  )
  check(
    (await ackDialog.getByText(/Mình đã hủy lịch hẹn này\./).count()) === 0,
    'False cancellation appeared in online transcript',
  )

  await wire({ serverContent: { inputTranscription: { text: 'Mình tham dự nhé' } } })
  await tool('ack-premature-turn1', 'acknowledge')
  await wait('ack-premature-turn1')
  await turn('', true, 'Mình đang kiểm tra thông tin.')
  await page.waitForFunction(() =>
    window.instructions.some((text) => text.includes('Bạn xác nhận tham dự cuộc hẹn này chứ?')),
  )
  check(
    decisionRequests.length === 0,
    'Premature Turn-1 acknowledge toolCall persisted before confirmation',
  )
  check(
    (await ackDialog.getByText('Cuộc gọi đang diễn ra', { exact: true }).count()) === 1,
    'Premature Turn-1 acknowledge toolCall hung up',
  )

  await turn('Mình tham dự nhé.', true, 'Bạn có muốn nghe thêm chi tiết trước khi tham dự không?')
  await tool('ack-info-affirm', 'acknowledge')
  await wait('ack-info-affirm')
  await turn('Dạ', true)
  check(
    decisionRequests.length === 0,
    'Affirming an informational question triggered acknowledge persistence',
  )

  await askAck()
  await tool('ack-early-negated', 'acknowledge')
  await turn('Đồng ý', false)
  await wait('ack-early-negated')
  check(decisionRequests.length === 0, 'Partial transcript triggered acknowledge persistence')
  await turn(' nhưng tôi chưa xác nhận tham dự.', true)
  check(decisionRequests.length === 0, 'Negated final transcript triggered acknowledge persistence')

  await askAck()
  await tool('ack-cancelled', 'acknowledge')
  await wait('ack-cancelled')
  await wire({ toolCallCancellation: { ids: ['ack-cancelled'] } })
  await turn('Đồng ý, xác nhận tham dự.', true)
  check(decisionRequests.length === 0, 'Cancelled acknowledge tool triggered persistence')

  await askAck()
  await tool('ack-no-transcript', 'acknowledge')
  await wait('ack-no-transcript')
  check(decisionRequests.length === 0, 'Acknowledge tool without transcript triggered persistence')

  const ackDecisionRes = page.waitForResponse(
    (response) => response.url().endsWith('/decision') && response.request().method() === 'POST',
    { timeout: 4000 },
  )
  await turn('Đồng ý, xác nhận tham dự.', true)
  await ackDecisionRes
  check(
    decisionRequests.length === 1 &&
      decisionRequests[0].action === 'acknowledge' &&
      decisionRequests[0].via === 'voice' &&
      decisionRequests[0].confirmationId === ackConfirmationId,
    'Finalized explicit acknowledge confirmation did not reach /decision once',
  )
  await page.waitForFunction(() =>
    window.demoActions.some((a) => a.decisionAction === 'acknowledge'),
  )

  // 2. Main Home /?nhac-thu=... urgent travel call -> safety guards -> confirmed ride via voice.
  activeCase = {
    id: rideCaseId,
    path: '/ca-nhan/cuoc-hen/' + rideCaseId,
    version: 1,
    remindEnabled: true,
    remindedAt: new Date(nowMs - 5_000).toISOString(),
    urgentAt: new Date(nowMs - 2_000).toISOString(),
    voiceAvailable: true,
    callStatus: null,
    callStatusAt: null,
    ringUntil: new Date(nowMs + 30_000).toISOString(),
    choiceExpiresAt: new Date(nowMs + 6 * 60_000).toISOString(),
    departureNoticeAt: null,
    plan: {
      kind: 'travel',
      choices: ['self', 'ride', 'other'],
      leaveAt: new Date(nowMs + 6 * 60_000).toISOString(),
      etaMinutes: 30,
      bufferMinutes: 5,
      reminderAt: new Date(nowMs - 5_000).toISOString(),
      ride: { label: 'Xe đặt qua ứng dụng', pickupMinutes: 4 },
    },
    decision: null,
    event: {
      title: 'Hẹn thử sắp đến tại Nhà Văn hóa Thanh Niên',
      status: 'in-person',
      source: 'sample',
      reminderTrial: true,
      startAt: new Date(nowMs + 41 * 60_000).toISOString(),
      endAt: new Date(nowMs + 71 * 60_000).toISOString(),
      location: 'Nhà Văn hóa Thanh Niên, Quận 1, TP.HCM',
      preparation: null,
    },
  }
  activeConfirmationId = rideConfirmationId
  voiceRequests = []
  decisionRequests = []

  await page.goto(new URL('/?nhac-thu=' + rideCaseId, origin).href)
  const rideRinging = page.locator('dialog.call-dialog[open][data-ringing="true"]')
  await rideRinging.waitFor({ timeout: 15000 })
  await rideRinging.getByRole('button', { name: 'Nghe máy', exact: true }).click()

  const dialog = page.getByRole('dialog', { name: 'PAPA' })
  await dialog.getByText('Cuộc gọi đang diễn ra', { exact: true }).waitFor()
  check(
    voiceRequests.length === 1 && voiceRequests[0].invitation === true,
    'Trial urgent call did not send invitation handshake',
  )

  const askRide = () => turn('Đặt xe giúp mình.', true, 'Bạn xác nhận đặt xe chứ?')
  await turn('Tôi không muốn đi nữa.', true, 'Ra điểm đón xe ngay.')
  await page.waitForFunction(() =>
    window.instructions.some((text) => text.includes('bỏ cuộc hẹn này')),
  )
  check(
    (await dialog.getByText(/Ra điểm đón xe ngay\./).count()) === 0,
    'Ambiguous attendance displayed an unrelated instruction',
  )

  await turn(
    'Tôi không muốn đi xe, tôi sẽ đi bộ.',
    true,
    'Bạn sẽ đi bộ đến Nhà Văn hóa Thanh Niên.',
  )
  await dialog.getByText(/Bạn sẽ đi bộ đến Nhà Văn hóa Thanh Niên\./).waitFor()
  await turn(
    'Tôi không muốn đi xe, đi bộ có kịp không?',
    true,
    'Bạn có thể cho mình biết điểm xuất phát?',
  )
  await dialog.getByText(/cho mình biết điểm xuất phát/).waitFor()

  for (const refusal of ['Tôi chưa đồng ý, đừng đặt xe.', 'Tôi chưa đồng ý đâu.']) {
    await turn(refusal, true, 'Mình đã hủy yêu cầu đặt xe.')
    await turn('', true, 'Được, mình sẽ dừng ở đây.')
  }
  check(
    (await page.evaluate(
      () => window.instructions.filter((text) => text.includes('mình sẽ dừng')).length,
    )) === 2,
    'Repeated refusals did not request a safe response each time',
  )
  check(
    (await dialog.getByText(/Mình đã hủy yêu cầu đặt xe\./).count()) === 0,
    'False cancellation appeared in the call transcript',
  )

  await wire({ serverContent: { inputTranscription: { text: 'Đặt xe hộ mình' } } })
  await tool('premature-turn1', 'ride')
  await wait('premature-turn1')
  await turn('', true, 'Mình đang kiểm tra thông tin.')
  await page.waitForFunction(() =>
    window.instructions.some((text) => text.includes('Bạn xác nhận đặt xe chứ?')),
  )
  check(
    decisionRequests.length === 0,
    'Premature Turn-1 toolCall persisted a ride before confirmation',
  )
  check(
    (await dialog.getByText('Cuộc gọi đang diễn ra', { exact: true }).count()) === 1,
    'Premature Turn-1 toolCall hung up the live call',
  )

  await turn('Đặt xe giúp mình.', true, 'Bạn có muốn nghe giá chuyến xe trước không?')
  await tool('info-question-affirm', 'ride')
  await wait('info-question-affirm')
  await turn('Dạ', true)
  check(
    decisionRequests.length === 0,
    'Affirming an informational fare question triggered ride persistence',
  )

  await askRide()
  await tool('early-negated', 'ride')
  await turn('Đồng ý', false)
  await wait('early-negated')
  check(decisionRequests.length === 0, 'Partial transcript triggered persistence')
  await turn(' nhưng tôi không muốn đặt xe.', true)
  check(decisionRequests.length === 0, 'Negated final transcript triggered persistence')

  await askRide()
  await tool('early-cancelled', 'ride')
  await wait('early-cancelled')
  await wire({ toolCallCancellation: { ids: ['early-cancelled'] } })
  await turn('Đồng ý, chốt đặt xe.', true)
  check(decisionRequests.length === 0, 'Cancelled tool triggered persistence')

  await askRide()
  await tool('early-confirmed', 'ride')
  await wait('early-confirmed')
  check(decisionRequests.length === 0, 'Tool without transcript triggered persistence')

  const rideDecisionRes = page.waitForResponse(
    (response) => response.url().endsWith('/decision') && response.request().method() === 'POST',
    { timeout: 4000 },
  )
  await turn('Đồng ý, chốt đặt xe.', true)
  await rideDecisionRes
  check(
    decisionRequests.length === 1 &&
      decisionRequests[0].action === 'ride' &&
      decisionRequests[0].via === 'voice' &&
      decisionRequests[0].confirmationId === rideConfirmationId,
    'Finalized explicit ride confirmation did not reach the API once',
  )
  await page.waitForFunction(() => window.demoActions.some((a) => a.decisionAction === 'ride'))
  await dialog.waitFor({ state: 'hidden' })
  await page.getByText('Chuyến xe của bạn', { exact: true }).waitFor({ timeout: 5000 })
  await page
    .getByText('Thời gian đón và tiến trình chuyến xe được cập nhật trực tiếp trên PAPA.', {
      exact: true,
    })
    .waitFor()
  await page.getByRole('button', { name: 'Đổi sang Tự đi', exact: true }).waitFor()

  // 2b. Regression test: comma-separated confirmation mentioning "điểm đón" + retry turn must not infinite-loop.
  const loopFixCaseId = 'e2e4f6a8-1234-4567-89ab-cdef01234567'
  const loopFixConfirmId = 'f3f5a7b9-2345-4678-9abc-def012345678'
  const loopNowMs = Date.now()
  activeCase = {
    id: loopFixCaseId,
    path: '/ca-nhan/cuoc-hen/' + loopFixCaseId,
    version: 1,
    remindEnabled: true,
    remindedAt: new Date(loopNowMs - 5_000).toISOString(),
    urgentAt: new Date(loopNowMs - 2_000).toISOString(),
    voiceAvailable: true,
    callStatus: null,
    callStatusAt: null,
    ringUntil: new Date(loopNowMs + 30_000).toISOString(),
    choiceExpiresAt: new Date(loopNowMs + 6 * 60_000).toISOString(),
    departureNoticeAt: null,
    plan: {
      kind: 'travel',
      choices: ['self', 'ride', 'other'],
      leaveAt: new Date(loopNowMs + 6 * 60_000).toISOString(),
      etaMinutes: 28,
      bufferMinutes: 5,
      reminderAt: new Date(loopNowMs - 5_000).toISOString(),
      ride: { label: 'Xe đặt qua ứng dụng', pickupMinutes: 4 },
    },
    decision: null,
    event: {
      title: 'Kiểm tra không lặp xác nhận',
      status: 'in-person',
      source: 'sample',
      reminderTrial: true,
      startAt: new Date(loopNowMs + 40 * 60_000).toISOString(),
      endAt: new Date(loopNowMs + 70 * 60_000).toISOString(),
      location: 'Nhà Văn hóa Thanh Niên, Quận 1, TP.HCM',
      preparation: null,
    },
  }
  activeConfirmationId = loopFixConfirmId
  decisionRequests = []

  await page.goto(new URL('/?nhac-thu=' + loopFixCaseId, origin).href)
  const loopRinging = page.locator('dialog.call-dialog[open][data-ringing="true"]')
  await loopRinging.waitFor({ timeout: 15000 })
  await loopRinging.getByRole('button', { name: 'Nghe máy', exact: true }).click()
  const loopDialog = page.getByRole('dialog', { name: 'PAPA' })
  await loopDialog.getByText('Cuộc gọi đang diễn ra', { exact: true }).waitFor()

  await turn(
    'Ừ, đặt xe giúp mình nhé',
    true,
    'Điểm đón là Chợ Bến Thành, điểm đến là Nhà Văn hóa Thanh Niên, bạn xác nhận đặt xe chứ?',
  )
  // Simulate an unclear noise turn where bot re-asks confirmation (previously wiped priorIntent and looped forever!).
  await turn('Alo alo', true, 'Bạn xác nhận đặt xe chứ?')
  const loopDecisionRes = page.waitForResponse(
    (response) => response.url().endsWith('/decision') && response.request().method() === 'POST',
    { timeout: 4000 },
  )
  await tool('loop-fix-confirm', 'ride')
  await turn('Vâng ạ, xác nhận đặt xe', true)
  await loopDecisionRes
  check(
    decisionRequests.length === 1 && decisionRequests[0].action === 'ride',
    'Ride confirmation looped instead of persisting after clarifying prompt mentioning điểm đón',
  )
  await loopDialog.waitFor({ state: 'hidden' })
  await page.getByText('Chuyến xe của bạn', { exact: true }).waitFor({ timeout: 5000 })

  // 2c. Regression check: clicking "Hội thoại mới" opens a clean new chat without leaking Chuyến xe or nhac-thu.
  await page.locator('button.chat-history-quick-new').click()
  await page.waitForFunction(
    () => {
      const params = new URLSearchParams(window.location.search)
      return Boolean(params.get('conversation')) && !params.has('nhac-thu')
    },
    { timeout: 5000 },
  )
  await page.getByText('Hôm nay mình có thể giúp gì?', { exact: true }).waitFor({ timeout: 5000 })
  check(
    (await page.getByText('Chuyến xe của bạn', { exact: true }).count()) === 0,
    'Ride progress card leaked into a brand-new conversation',
  )

  // 3. Main Home urgent travel call decline -> /call-response { status: 'declined' } + alternative HITL card -> choose Tự đi.
  const sec3NowMs = Date.now()
  activeCase = {
    id: declineCaseId,
    path: '/ca-nhan/cuoc-hen/' + declineCaseId,
    version: 1,
    remindEnabled: true,
    remindedAt: new Date(sec3NowMs - 5_000).toISOString(),
    urgentAt: new Date(sec3NowMs - 2_000).toISOString(),
    voiceAvailable: true,
    callStatus: null,
    callStatusAt: null,
    ringUntil: new Date(sec3NowMs + 30_000).toISOString(),
    choiceExpiresAt: new Date(sec3NowMs + 6 * 60_000).toISOString(),
    departureNoticeAt: null,
    plan: {
      kind: 'travel',
      choices: ['self', 'ride', 'other'],
      leaveAt: new Date(sec3NowMs + 6 * 60_000).toISOString(),
      etaMinutes: 25,
      reminderAt: new Date(sec3NowMs - 5_000).toISOString(),
      ride: { label: 'Xe đặt qua ứng dụng', pickupMinutes: 4 },
    },
    decision: null,
    event: {
      title: 'Trao đổi nhanh tại Nhà Văn hóa Thanh Niên',
      status: 'in-person',
      source: 'sample',
      startAt: new Date(sec3NowMs + 35 * 60_000).toISOString(),
      endAt: new Date(sec3NowMs + 65 * 60_000).toISOString(),
      location: 'Nhà Văn hóa Thanh Niên, Quận 1, TP.HCM',
      preparation: null,
    },
  }
  callResponseRequests = []
  decisionRequests = []

  const existingConversationId = '11111111-2222-4333-8444-555555555555'
  await page.goto(new URL('/?conversation=' + existingConversationId, origin).href)
  await page.evaluate((caseId) => {
    window.dispatchEvent(new CustomEvent('papa-demo-trial-scheduled', { detail: { caseId } }))
  }, declineCaseId)
  await page.waitForFunction(
    ([convId, cId]) => {
      const params = new URLSearchParams(window.location.search)
      return params.get('conversation') === convId && params.get('nhac-thu') === cId
    },
    [existingConversationId, declineCaseId],
  )
  const declineRinging = page.locator('dialog.call-dialog[open][data-ringing="true"]')
  await declineRinging.waitFor({ timeout: 15000 })
  const declineRes = page.waitForResponse(
    (response) =>
      response.url().endsWith('/call-response') && response.request().method() === 'POST',
    { timeout: 4000 },
  )
  await declineRinging.getByRole('button', { name: 'Từ chối', exact: true }).click()
  await declineRes
  await declineRinging.waitFor({ state: 'hidden' })
  check(
    callResponseRequests.length === 1 &&
      callResponseRequests[0].status === 'declined' &&
      callResponseRequests[0].version === 1,
    'Declining urgent call did not persist callStatus=declined',
  )
  await page
    .getByText(
      'Bạn đã từ chối cuộc gọi. Xem các phương án thay thế trên thẻ ngay phía trên hoặc nhắn PAPA tìm cách khác nhé.',
      { exact: true },
    )
    .waitFor()
  await page.waitForFunction(() => window.demoActions.some((a) => a.callStatus === 'declined'))
  await page.getByRole('button', { name: 'Tìm phương án khác', exact: true }).waitFor()
  const selfChoiceRes = page.waitForResponse(
    (response) => response.url().endsWith('/decision') && response.request().method() === 'POST',
    { timeout: 4000 },
  )
  await page.getByRole('button', { name: 'Tự đi', exact: true }).click()
  await selfChoiceRes
  check(
    decisionRequests.length === 1 && decisionRequests[0].action === 'self',
    'Choosing Tự đi on declined card did not persist decision action=self',
  )
  await page.waitForFunction(() => window.demoActions.some((a) => a.decisionAction === 'self'))
  await page
    .getByText('Bạn đã chọn tự di chuyển cho cuộc hẹn này.', { exact: true })
    .waitFor({ timeout: 5000 })

  // 4. Regression check: microphone/getUserMedia failure keeps error notice visible on Chat Home and does not re-open/clear it.
  const sec4NowMs = Date.now()
  activeCase = {
    id: micErrorCaseId,
    path: '/ca-nhan/cuoc-hen/' + micErrorCaseId,
    version: 1,
    remindEnabled: true,
    remindedAt: new Date(sec4NowMs - 5_000).toISOString(),
    urgentAt: new Date(sec4NowMs - 2_000).toISOString(),
    voiceAvailable: true,
    callStatus: null,
    callStatusAt: null,
    ringUntil: new Date(sec4NowMs + 30_000).toISOString(),
    choiceExpiresAt: null,
    departureNoticeAt: null,
    plan: {
      kind: 'online',
      choices: ['acknowledge', 'other'],
      reminderAt: new Date(sec4NowMs - 5_000).toISOString(),
    },
    decision: null,
    event: {
      title: 'Kiểm tra lỗi micro',
      status: 'online',
      source: 'sample',
      startAt: new Date(sec4NowMs + 8 * 60_000).toISOString(),
      endAt: new Date(sec4NowMs + 38 * 60_000).toISOString(),
      location: 'https://meet.example/mic-test',
      preparation: null,
    },
  }
  voiceRequests = []

  await page.goto(new URL('/', origin).href)
  const micErrorRinging = page.locator('dialog.call-dialog[open][data-ringing="true"]')
  await micErrorRinging.waitFor({ timeout: 15000 })
  await page.evaluate(() => {
    window.__rejectMic = true
  })
  const refreshAfterError = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/appointments/attention',
    { timeout: 5000 },
  )
  await micErrorRinging.getByRole('button', { name: 'Nghe máy', exact: true }).click()
  await micErrorRinging.waitFor({ state: 'hidden' })
  const micErrorNotice = page.getByText(
    'Mình chưa mở được cuộc gọi. Bạn có thể trao đổi trong chat.',
    { exact: true },
  )
  await micErrorNotice.waitFor()
  await refreshAfterError
  await page.waitForTimeout(300)
  check(await micErrorNotice.isVisible(), 'Microphone error notice was cleared on Chat Home')
  check(
    (await page.locator('dialog.call-dialog[open]').count()) === 0,
    'Closed call dialog re-opened after microphone error',
  )
  check(voiceRequests.length === 0, 'Microphone rejection unexpectedly called /voice')

  // 5. Overdue (past recommended departure) fallback card on Chat Home -> Soạn tin báo đến muộn & Đã tự xử lý.
  const overdueCaseId = 'f8a1b2c3-4455-4666-8777-889900aabbcc'
  const sec5NowMs = Date.now()
  decisionRequests = []
  activeCase = {
    id: overdueCaseId,
    path: '/ca-nhan/cuoc-hen/' + overdueCaseId,
    version: 1,
    remindEnabled: true,
    remindedAt: new Date(sec5NowMs - 60_000).toISOString(),
    urgentAt: null,
    voiceAvailable: true,
    callStatus: null,
    callStatusAt: null,
    ringUntil: null,
    choiceExpiresAt: new Date(sec5NowMs - 120_000).toISOString(),
    departureNoticeAt: new Date(sec5NowMs - 30_000).toISOString(),
    plan: {
      kind: 'travel',
      choices: ['self', 'ride', 'other'],
      leaveAt: new Date(sec5NowMs - 120_000).toISOString(),
      etaMinutes: 25,
    },
    decision: null,
    event: {
      title: 'Hẹn sắp diễn ra tại Nhà Văn hóa Thanh Niên (Quá giờ đi)',
      status: 'in-person',
      source: 'sample',
      reminderTrial: true,
      startAt: new Date(sec5NowMs + 22 * 60_000).toISOString(),
      endAt: new Date(sec5NowMs + 52 * 60_000).toISOString(),
      location: 'Nhà Văn hóa Thanh Niên, Quận 1, TP.HCM',
      preparation: null,
    },
    widgets: [
      {
        id: `personal:event:${overdueCaseId}`,
        type: 'personal.event_detail',
        domain: 'personal',
        source: 'sandbox',
        sourceDetail: 'Lịch mẫu',
        version: 1,
        title: 'Hẹn sắp diễn ra tại Nhà Văn hóa Thanh Niên (Quá giờ đi)',
        subtitle: 'Lịch mẫu',
        caseRef: {
          caseKind: 'appointment',
          caseId: overdueCaseId,
          path: '/ca-nhan/cuoc-hen/' + overdueCaseId,
        },
        proactive: {
          whyNow:
            'Đã quá giờ đi dự kiến. Bạn có thể soạn tin báo đến muộn hoặc tìm phương án khác.',
          urgency: 'urgent',
          trigger: 'worker_schedule',
        },
        data: {
          caseId: overdueCaseId,
          eventTitle: 'Hẹn sắp diễn ra tại Nhà Văn hóa Thanh Niên (Quá giờ đi)',
          eventStatus: 'in-person',
          calendarSource: 'sample',
          startAt: new Date(sec5NowMs + 22 * 60_000).toISOString(),
          endAt: new Date(sec5NowMs + 52 * 60_000).toISOString(),
          location: 'Nhà Văn hóa Thanh Niên, Quận 1, TP.HCM',
          editable: false,
          noticeTitle: 'Đã quá giờ nên xuất phát · Có thể đến trễ',
          noticeBody:
            'Đã quá giờ đi dự kiến. Bạn có thể soạn tin báo đến muộn hoặc tìm phương án khác.',
        },
        hitlActions: [
          {
            id: 'event-late-message',
            kind: 'chat_prompt',
            label: 'Soạn tin báo đến muộn',
            variant: 'primary',
            icon: 'clock',
            disabled: false,
            prompt:
              'Mình bị trễ giờ đi cuộc hẹn này, soạn giúp lời nhắn báo đến muộn và gợi ý phương án xử lý',
            mode: 'send',
            focusId: overdueCaseId,
          },
          {
            id: 'event-find-alternative',
            kind: 'chat_prompt',
            label: 'Tìm phương án khác',
            variant: 'secondary',
            icon: 'arrow',
            disabled: false,
            prompt:
              'Đã quá giờ xuất phát cho cuộc hẹn này, gợi ý phương án khác (đổi giờ, họp online hoặc tự đi gấp)',
            mode: 'send',
            focusId: overdueCaseId,
          },
          {
            id: 'event-self-handle-late',
            kind: 'api',
            label: 'Đã tự xử lý',
            variant: 'ghost',
            icon: 'check',
            disabled: false,
            request: {
              method: 'POST',
              endpoint: `/api/appointments/cases/${overdueCaseId}/decision`,
              body: { action: 'other', detail: 'Tự xử lý khi trễ giờ' },
              versionField: 'version',
              expectedVersion: 1,
              sessionBound: true,
            },
            onSuccess: {
              kind: 'replace_widget',
              successMessage: 'Đã ghi nhận bạn tự xử lý cuộc hẹn này.',
            },
            onConflict: 'reload_widget',
          },
        ],
      },
    ],
  }

  await page.goto(new URL('/?nhac-thu=' + overdueCaseId, origin).href)
  await page
    .getByText('Đã quá giờ nên xuất phát · Có thể đến trễ', { exact: true })
    .waitFor({ timeout: 5000 })
  await page.getByRole('button', { name: 'Soạn tin báo đến muộn', exact: true }).waitFor()
  const lateHandleRes = page.waitForResponse(
    (response) => response.url().endsWith('/decision') && response.request().method() === 'POST',
    { timeout: 4000 },
  )
  await page.getByRole('button', { name: 'Đã tự xử lý', exact: true }).click()
  await lateHandleRes
  check(
    decisionRequests.length === 1 && decisionRequests[0].action === 'other',
    'Overdue fallback self-handle action did not persist action=other',
  )

  return {
    homeUrgentRing: 'auto-opened on / and /?nhac-thu=...',
    acknowledgeFlow: 'verified safety guards and voice acknowledge decision',
    rideFlow: 'verified safety guards and voice ride decision',
    noLoopRideFlow:
      'verified comma-separated điểm đón prompt and unclear retry confirm cleanly without loop',
    declineFlow: 'verified call-response declined and Demo event',
    micErrorFlow: 'verified error notice stays visible and dialog does not re-open',
    overdueFallbackFlow: 'verified overdue late-arrival notice and fallback action persistence',
  }
}
