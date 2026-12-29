export async function loadAgentContext({ sessionId, caseKind, caseId }, readers) {
  if (!sessionId || !caseId || !Object.hasOwn(readers, caseKind)) return null

  // The owning module checks the session, case ownership and source access.
  const context = await readers[caseKind](sessionId, caseId)
  if (!context) return null

  const { caseVersion, facts, recentMessages, missingFacts } = context
  return { caseVersion, facts, recentMessages: recentMessages.slice(-14), missingFacts }
}

export function financeThread(finance) {
  const forecast = finance.forecast
  if (finance.cases?.length) return 'repayment'
  if (forecast?.amountVnd > 0) return 'purchase-impact'
  if (forecast?.status === 'short') return 'known-shortfall'
  if (forecast?.history?.estimatedForecast?.status === 'short') return 'estimated-shortfall'
  return 'wallet-review'
}

function redactPii(text) {
  return String(text ?? '')
    .normalize('NFC')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/(?:\+?84|0)(?:[\s.-]?\d){8,10}\b/g, '[sdt]')
    .replace(/\b\d{9,12}\b/g, '[ma-so]')
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(
      /\b(?:m[ậa]t\s*kh[ẩa]u|password|pass|m[ãa]\s*otp|otp|stk|s[ốo]\s*t[àa]i\s*kho[ảa]n|cccd|cmnd)\s*(?:l[àa]|:|=)?\s*[^\s,;]+/gi,
      '[bao-mat]',
    )
    .replace(/\s+/g, ' ')
    .trim()
}

export function summarizePreviousTurn(turn) {
  if (!turn || !turn.response) return undefined
  const route = turn.response.route ?? 'general'
  const domains = Array.isArray(turn.response.tasks)
    ? turn.response.tasks.map((task) => task.domain)
    : undefined
  const rawAnswer = redactPii(turn.response.answer ?? '')
  let assistantPrompt
  if (rawAnswer && route !== 'finance' && !domains?.includes('finance')) {
    if (route === 'personal' || domains?.includes('personal')) {
      const questions = rawAnswer.match(/[^.!?]*\?/g)
      const lastQuestion = questions?.at(-1)?.trim()
      if (lastQuestion) assistantPrompt = lastQuestion.slice(0, 220)
    } else {
      const sentences = rawAnswer.split(/(?<=[.!?])\s+/).filter(Boolean)
      const tail = sentences.slice(-2).join(' ').trim() || rawAnswer
      assistantPrompt = tail.slice(0, 240)
    }
  }
  return {
    user: redactPii(turn.message ?? '').slice(0, 220),
    route,
    ...(domains?.length ? { domains } : {}),
    ...(turn.response.needsClarification ? { needsClarification: true } : {}),
    ...(assistantPrompt ? { assistantPrompt } : {}),
  }
}

// Hermes turn_context.py restores the session history before assembling a turn.
// Home only gives the router topic labels for turns that used private records.
export function buildHomeContext(
  history,
  requestedFocus,
  clearFocus = false,
  conversationSummary = undefined,
) {
  const recent = history.at(-1)?.response.route
  const lastFocusBoundary = history.findLastIndex(
    (turn) => turn.response.route !== 'personal' || turn.response.clearFocus,
  )
  const selected = history
    .slice(lastFocusBoundary + 1)
    .findLast((turn) => Array.isArray(turn.response.selected))?.response.selected
  const recentTurns = history.slice(-16)
  const shoppingIndex = recentTurns.findLastIndex((turn) => turn.response.shopping)
  const workshopIndex = recentTurns.findLastIndex(
    (turn) =>
      Array.isArray(turn.response.widgets) &&
      turn.response.widgets.some(
        (w) =>
          w?.type === 'workshop.event_suggestions' &&
          Array.isArray(w?.data?.events) &&
          w.data.events.length,
      ),
  )
  const cleanSummary =
    history.length > 16 && typeof conversationSummary === 'string' && conversationSummary.trim()
      ? conversationSummary.trim().slice(0, 500)
      : undefined
  return {
    recent,
    focusRef: requestedFocus ?? (!clearFocus && selected?.length === 1 ? selected[0] : undefined),
    ...(cleanSummary ? { conversationSummary: cleanSummary } : {}),
    topics: recentTurns.map((turn, index) => {
      const appointments = Array.isArray(turn.response.actions)
        ? turn.response.actions
            .filter(
              (action) =>
                action?.kind === 'appointment' &&
                typeof action.label === 'string' &&
                action.label.trim(),
            )
            .slice(0, 4)
            .map((action) => action.label.trim().slice(0, 120))
        : []
      const workshopEvents =
        index === workshopIndex && Array.isArray(turn.response.widgets)
          ? turn.response.widgets
              .filter(
                (w) => w?.type === 'workshop.event_suggestions' && Array.isArray(w?.data?.events),
              )
              .flatMap((w) => w.data.events)
              .slice(0, 6)
              .map(({ slug, name }, i) => ({
                position: i + 1,
                slug: String(slug ?? '').slice(0, 64),
                name: String(name ?? '').slice(0, 120),
              }))
              .filter((event) => event.slug || event.name)
          : []
      return {
        topic: turn.response.route,
        ...(index === shoppingIndex && turn.response.shopping
          ? {
              shopping: {
                products: turn.response.shopping.products
                  ?.slice(0, 8)
                  .map(({ name, sku }, i) => ({ position: i + 1, name: name.slice(0, 120), sku })),
                recipe: (
                  turn.response.shopping.recipe?.name ?? turn.response.shopping.ingredients?.name
                )?.slice(0, 120),
              },
            }
          : {}),
        ...(workshopEvents.length ? { workshop: { events: workshopEvents } } : {}),
        ...(appointments.length ? { appointments } : {}),
        user: redactPii(turn.message).slice(0, 220),
        ...(turn.response.finance && { financeThread: financeThread(turn.response.finance) }),
        ...(turn.response.tasks?.length && {
          domains: turn.response.tasks.map((task) => task.domain),
        }),
        ...(turn.response.route === 'general' &&
        !turn.response.tasks?.length &&
        !turn.response.finance &&
        !turn.response.financeBasis &&
        !turn.response.calendarEpoch &&
        !turn.response.calendarBasis?.length
          ? {
              answer:
                turn.response.answer == null
                  ? undefined
                  : redactPii(turn.response.answer).slice(0, 800),
            }
          : {}),
        sourceState: 'historical_context_only_read_current_source_before_assessment',
      }
    }),
  }
}

function dedupeStrings(values, limit, maxLength) {
  const result = []
  const seen = new Set()
  for (const raw of values) {
    const label = typeof raw === 'string' ? raw.trim().slice(0, maxLength) : ''
    if (!label || seen.has(label)) continue
    seen.add(label)
    result.push(label)
    if (result.length >= limit) break
  }
  return result
}

function parseBudgetHint(raw) {
  const text = String(raw ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replaceAll('đ', 'd')
  const kMatch = /(\d+(?:[.,]\d+)?)\s*(k|nghin|ngan|trieu|tr)\b/.exec(text)
  if (kMatch) {
    const n = Number(kMatch[1].replace(',', '.'))
    if (Number.isFinite(n) && n >= 0) {
      return Math.trunc(n * (kMatch[2] === 'trieu' || kMatch[2] === 'tr' ? 1_000_000 : 1000))
    }
  }
  const plainDigits = /(\d[\d.,]{3,})/.exec(text)
  if (plainDigits) {
    const n = Number(plainDigits[1].replace(/[.,]/g, ''))
    if (Number.isSafeInteger(n) && n >= 0) return n
  }
  return undefined
}

export async function loadPersonalProfile(pool, ownerId, memoryEnabled = true) {
  if (!pool || !ownerId || typeof pool.query !== 'function') return undefined
  const empty = { rows: [] }
  const [
    personalRes,
    workshopRes,
    adaptiveRes,
    workshopRegRes,
    shoppingRes,
    convMemRes,
    apptPrefRes,
  ] = await Promise.all([
    pool
      .query('SELECT display_name FROM personal_profiles WHERE recipient = $1 LIMIT 1', [ownerId])
      .catch(() => empty),
    pool
      .query(
        'SELECT preferred_keywords, max_budget_vnd FROM workshop_profiles WHERE recipient = $1 LIMIT 1',
        [ownerId],
      )
      .catch(() => empty),
    memoryEnabled
      ? pool
          .query(
            "SELECT value FROM agent_adaptive_preferences WHERE owner_id = $1 AND field = 'shopping.branch' ORDER BY version DESC LIMIT 1",
            [ownerId],
          )
          .catch(() => empty)
      : empty,
    memoryEnabled
      ? pool
          .query(
            "SELECT event_name FROM workshop_registrations WHERE recipient = $1 AND status IN ('confirmed', 'paid', 'registered') ORDER BY created_at DESC LIMIT 8",
            [ownerId],
          )
          .catch(() => empty)
      : empty,
    memoryEnabled
      ? pool
          .query('SELECT conversation FROM shopping_conversations WHERE recipient = $1 LIMIT 1', [
            ownerId,
          ])
          .catch(() => empty)
      : empty,
    memoryEnabled
      ? pool
          .query(
            'SELECT DISTINCT ON (field) field, value, deleted_at FROM agent_conversational_memories WHERE owner_id = $1 ORDER BY field, version DESC',
            [ownerId],
          )
          .catch(() => empty)
      : empty,
    pool
      .query('SELECT origin FROM appointment_preferences WHERE recipient = $1 LIMIT 1', [ownerId])
      .catch(() => empty),
  ])
  const summary = {}
  const displayName = personalRes?.rows?.[0]?.display_name
  if (typeof displayName === 'string' && displayName.trim()) {
    summary.displayName = displayName.trim().slice(0, 90)
  }
  const preferredBranch = adaptiveRes?.rows?.[0]?.value
  if (typeof preferredBranch === 'string' && preferredBranch.trim()) {
    summary.preferredAbbyBranch = preferredBranch.trim().slice(0, 80)
  }
  const wsRow = workshopRes?.rows?.[0]
  if (Array.isArray(wsRow?.preferred_keywords)) {
    const interests = dedupeStrings(
      wsRow.preferred_keywords.map((item) => String(item ?? '')),
      12,
      60,
    )
    if (interests.length) summary.workshopInterests = interests
  }
  if (wsRow?.max_budget_vnd !== null && wsRow?.max_budget_vnd !== undefined) {
    const budget = Number(wsRow.max_budget_vnd)
    if (Number.isFinite(budget) && budget >= 0) summary.workshopMaxBudgetVnd = Math.trunc(budget)
  }
  const attended = dedupeStrings(
    (workshopRegRes?.rows ?? []).map((row) => row?.event_name),
    5,
    120,
  )
  if (attended.length) summary.attendedWorkshops = attended

  const conv = shoppingRes?.rows?.[0]?.conversation
  if (conv && typeof conv === 'object') {
    const rawItems = [
      ...(Array.isArray(conv?.view?.catalogItems)
        ? conv.view.catalogItems.map((item) => item?.name)
        : []),
      ...(Array.isArray(conv?.view?.plan?.items)
        ? conv.view.plan.items.map((item) => item?.name ?? item?.title)
        : []),
      typeof conv?.state?.dish === 'string' ? conv.state.dish : undefined,
    ]
    const recentItems = dedupeStrings(rawItems, 6, 100)
    if (recentItems.length) summary.recentShoppingItems = recentItems
  }

  for (const row of convMemRes?.rows ?? []) {
    if (!row || row.deleted_at || typeof row.value !== 'string' || !row.value.trim()) continue
    const val = row.value.trim()
    switch (row.field) {
      case 'shopping.allergy_diet': {
        const items = dedupeStrings(val.split(/[,;]/), 6, 80)
        if (items.length) summary.shoppingAllergies = items
        break
      }
      case 'shopping.taste': {
        const items = dedupeStrings(val.split(/[,;]/), 6, 80)
        if (items.length) summary.shoppingTastes = items
        break
      }
      case 'shopping.equipment': {
        const items = dedupeStrings(val.split(/[,;]/), 6, 80)
        if (items.length) summary.shoppingEquipment = items
        break
      }
      case 'shopping.branch':
        summary.preferredAbbyBranch ??= val.slice(0, 80)
        break
      case 'personal.transport':
        summary.preferredTransport = val.slice(0, 60)
        break
      case 'personal.origin':
        summary.preferredOrigin = val.slice(0, 100)
        break
      case 'workshop.interests': {
        const merged = dedupeStrings(
          [...(summary.workshopInterests ?? []), ...val.split(/[,;]/)],
          12,
          60,
        )
        if (merged.length) summary.workshopInterests = merged
        break
      }
      case 'workshop.schedule':
        summary.workshopSchedule = val.slice(0, 100)
        break
      case 'workshop.budget':
        if (summary.workshopMaxBudgetVnd === undefined) {
          const parsed = parseBudgetHint(val)
          if (parsed !== undefined) summary.workshopMaxBudgetVnd = parsed
        }
        break
    }
  }
  const savedOrigin = apptPrefRes?.rows?.[0]?.origin
  const originLabel =
    typeof savedOrigin === 'string'
      ? savedOrigin.trim()
      : typeof savedOrigin?.label === 'string'
        ? savedOrigin.label.trim()
        : ''
  if (originLabel) {
    summary.preferredOrigin ??= originLabel.slice(0, 100)
  }
  return Object.keys(summary).length ? summary : undefined
}
