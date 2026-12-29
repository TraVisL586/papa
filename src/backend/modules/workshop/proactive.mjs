import { createHash, randomUUID } from 'node:crypto'
import { generateText, Output } from 'ai'
import { z } from 'zod'
import { transaction } from '../../platform/transaction.mjs'
import { readWallet } from '../wallet/routes.mjs'
import { computeAvailableWalletVnd } from '../agent/tools/check-wallet-budget.mjs'
import { evaluateEventAgainstCalendarAndTravel } from '../agent/tools/check-calendar-fit.mjs'
import { modelFromEnvironment } from '../agent/harness/ai-provider.ts'
import { allowMemory } from '../../platform/auth/privacy.ts'

export { computeAvailableWalletVnd, evaluateEventAgainstCalendarAndTravel }

const scanPageSize = 100
const MAX_UJ1_PER_RUN = 3
const MAX_LLM_CANDIDATES = 24

const uj1RankSchema = z.object({
  picks: z
    .array(
      z.object({
        slug: z.string().trim().min(1).max(64),
        reason: z.string().trim().min(5).max(200),
      }),
    )
    .max(MAX_UJ1_PER_RUN),
})

export const normalizeText = (value) =>
  String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replaceAll('đ', 'd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

export function parseBudgetVnd(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : null
  }
  if (typeof raw !== 'string' || !raw.trim()) return null
  const trimmed = raw.trim()
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed)
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
  }
  const ascii = trimmed.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd')
  if (/\bmien phi\b/.test(ascii)) return 0
  const scaled = /(\d+(?:[.,]\d+)?)\s*(k|nghin|ngan|trieu|tr)\b/.exec(ascii)
  if (scaled) {
    const base = Number(scaled[1].replace(',', '.'))
    if (Number.isFinite(base) && base >= 0) {
      return Math.trunc(base * (scaled[2] === 'trieu' || scaled[2] === 'tr' ? 1_000_000 : 1_000))
    }
  }
  const digitsMatch = /(\d[\d.,]*)/.exec(ascii)
  if (digitsMatch) {
    const n = Number(digitsMatch[1].replace(/[.,]/g, ''))
    if (Number.isSafeInteger(n) && n >= 0) return n
  }
  return null
}

const CATEGORY_SYNONYMS = [
  [
    ['nhac song', 'nhac song concert', 'ca nhac'],
    [
      'concert',
      'nhac',
      'acoustic',
      'jazz',
      'live',
      'hoa nhac',
      'gala',
      'fest',
      'festival',
      'am nhac',
      'guitar',
      'lo fi',
    ],
  ],
  [
    ['concert'],
    [
      'concert',
      'nhac',
      'acoustic',
      'jazz',
      'live',
      'hoa nhac',
      'gala',
      'fest',
      'festival',
      'am nhac',
    ],
  ],
  [
    ['san khau', 'kich noi', 'san khau kich noi'],
    ['kich', 'san khau', 'nhac kich', 'broadway'],
  ],
  [
    ['hoi thao', 'hoi thao workshop'],
    ['workshop', 'hoi thao'],
  ],
  [['workshop'], ['workshop', 'hoi thao']],
  [
    ['hai doc thoai', 'stand up', 'hai doc thoai stand up'],
    ['stand up', 'standup', 'comedy', 'kich hai', 'ung tac'],
  ],
  [
    ['the thao', 'watch party', 'the thao watch party'],
    ['the thao', 'watch party', 'bong da', 'chay bo'],
  ],
  [
    ['tham quan', 'trai nghiem', 'tham quan trai nghiem'],
    ['trien lam', 'tham quan', 'trai nghiem', 'chieu phim', 'ky hoa'],
  ],
  [['workshop lam banh'], ['lam banh', 'brownie', 'banh quy', 'banh']],
  [
    ['workshop lam gom', 'thu cong', 'workshop lam gom thu cong'],
    ['lam gom', 'thu cong', 'terrazzo', 'nen thom', 'thiep'],
  ],
  [
    ['dem nhac acoustic', 'indie', 'dem nhac acoustic indie'],
    ['acoustic', 'indie', 'jazz', 'lo fi', 'guitar', 'nhac trinh'],
  ],
]

function expandKeywordTerms(raw) {
  const full = normalizeText(raw)
  if (!full) return []
  const terms = new Set([full])
  const parts = String(raw ?? '')
    .split(/[&/,;|()]+/)
    .map((part) => normalizeText(part))
    .filter((p) => p.length >= 2)
  for (const part of parts) terms.add(part)
  for (const [triggers, synonyms] of CATEGORY_SYNONYMS) {
    if (triggers.includes(full) || parts.some((part) => triggers.includes(part))) {
      for (const syn of synonyms) terms.add(syn)
    }
  }
  return [...terms]
}

export function matchesWorkshopPreference(event, profile, fallbackKeywords = []) {
  const keywords =
    Array.isArray(profile?.preferred_keywords) && profile.preferred_keywords.length > 0
      ? profile.preferred_keywords
      : fallbackKeywords
  if (!Array.isArray(keywords) || keywords.length === 0) {
    return { matched: false, matchedKeywords: [] }
  }
  const maxBudget = parseBudgetVnd(profile?.max_budget_vnd)
  if (
    maxBudget !== null &&
    typeof event?.defaultPriceVnd === 'number' &&
    event.defaultPriceVnd > maxBudget
  ) {
    return { matched: false, matchedKeywords: [] }
  }

  const haystack = normalizeText(
    [
      event?.name,
      event?.slug,
      event?.location,
      ...(Array.isArray(event?.items) ? event.items.map((item) => item?.name) : []),
    ]
      .filter(Boolean)
      .join(' '),
  )

  const matchedKeywords = []
  for (const raw of keywords) {
    const expanded = expandKeywordTerms(raw)
    if (expanded.length === 0) continue
    if (expanded.some((term) => haystack.includes(term))) {
      matchedKeywords.push(String(raw).trim())
    }
  }
  return { matched: matchedKeywords.length > 0, matchedKeywords }
}

export function createWorkshopProactive({
  pool,
  pretix,
  notifications,
  logger,
  rankModel = null,
  requireAccount = false,
}) {
  const inflightSessions = new Map()

  async function withSessionLock(recipient, action) {
    const existing = inflightSessions.get(recipient)
    const run = (existing ?? Promise.resolve()).catch(() => {}).then(action)
    inflightSessions.set(recipient, run)
    try {
      return await run
    } finally {
      if (inflightSessions.get(recipient) === run) {
        inflightSessions.delete(recipient)
      }
    }
  }

  async function readSessionContext(recipient, now = new Date()) {
    const empty = { rows: [] }
    const memoryAllowed = await allowMemory(pool, recipient, requireAccount).catch(
      () => !requireAccount,
    )
    const [profileRes, watchesRes, regsRes, wallet, memRes] = await Promise.all([
      pool
        .query(`SELECT * FROM workshop_profiles WHERE recipient = $1`, [recipient])
        .catch(() => empty),
      pool
        .query(`SELECT * FROM workshop_watches WHERE recipient = $1`, [recipient])
        .catch(() => empty),
      pool
        .query(
          `SELECT * FROM workshop_registrations WHERE recipient = $1 ORDER BY created_at DESC`,
          [recipient],
        )
        .catch(() => empty),
      readWallet(pool, recipient).catch(() => null),
      memoryAllowed
        ? pool
            .query(
              `SELECT DISTINCT ON (field) field, value, deleted_at
             FROM agent_conversational_memories
             WHERE owner_id = $1 AND field IN ('workshop.interests', 'workshop.budget', 'workshop.schedule')
             ORDER BY field, version DESC`,
              [recipient],
            )
            .catch(() => empty)
        : empty,
    ])

    const explicitProfile = profileRes.rows[0] ?? null
    const explicitKeywords = Array.isArray(explicitProfile?.preferred_keywords)
      ? explicitProfile.preferred_keywords.map((k) => String(k ?? '').trim()).filter(Boolean)
      : []

    let learnedInterestsRaw = ''
    let learnedBudgetRaw = null
    let scheduleHint = null
    for (const row of memRes.rows ?? []) {
      if (!row || row.deleted_at || typeof row.value !== 'string' || !row.value.trim()) continue
      if (row.field === 'workshop.interests') learnedInterestsRaw = row.value.trim()
      else if (row.field === 'workshop.budget') learnedBudgetRaw = row.value.trim()
      else if (row.field === 'workshop.schedule') scheduleHint = row.value.trim().slice(0, 120)
    }

    const learnedKeywords = learnedInterestsRaw
      ? learnedInterestsRaw
          .split(/[,;]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : []

    const mergedKeywords = []
    const seen = new Set()
    for (const raw of [...explicitKeywords, ...learnedKeywords]) {
      const clean = raw.slice(0, 60)
      const norm = normalizeText(clean)
      if (!clean || !norm || seen.has(norm)) continue
      seen.add(norm)
      mergedKeywords.push(clean)
      if (mergedKeywords.length >= 16) break
    }

    const explicitBudget = parseBudgetVnd(explicitProfile?.max_budget_vnd)
    const learnedBudget = parseBudgetVnd(learnedBudgetRaw)
    const mergedBudget = explicitBudget ?? learnedBudget

    const profile =
      explicitProfile || mergedKeywords.length > 0 || mergedBudget !== null || scheduleHint
        ? {
            ...(explicitProfile ?? {}),
            preferred_keywords: mergedKeywords,
            max_budget_vnd: mergedBudget,
            schedule_hint: scheduleHint,
          }
        : null

    return {
      profile,
      watches: watchesRes.rows,
      registrations: regsRes.rows,
      walletCheck: computeAvailableWalletVnd(wallet, now),
    }
  }

  async function rankWorkshopSuggestionsWithLlm({ profile, walletCheck, candidates }) {
    const model = rankModel ?? (process.env.PAPA_AI === '1' ? modelFromEnvironment() : null)
    if (!model || !candidates.length) return null
    try {
      const result = await generateText({
        model,
        maxRetries: 0,
        maxOutputTokens: 450,
        output: Output.object({ schema: uj1RankSchema }),
        providerOptions: { google: { thinkingConfig: { thinkingLevel: 'low' } } },
        abortSignal: AbortSignal.timeout(12_000),
        system: [
          'Bạn là bộ lọc gợi ý sự kiện thông minh cho PAPA.',
          'Chỉ chọn tối đa 3 slug sự kiện THẬT SỰ hợp với sở thích (và khung giờ gợi ý nếu có) từ danh sách candidates đã lọc sẵn ví & lịch rảnh.',
          'Nếu không có ứng viên nào thật sự hợp sở thích, trả {"picks": []}. Tuyệt đối không chọn ngoài danh sách và không bịa giá hoặc ngày giờ.',
          'Với mỗi sự kiện chọn, viết reason là 1 câu tiếng Việt ngắn gọn nêu rõ vì sao hợp gu và vừa ví/lịch.',
        ].join('\n'),
        prompt: JSON.stringify({
          preferredKeywords: profile.preferred_keywords,
          scheduleHint: profile.schedule_hint ?? null,
          maxBudgetVnd: parseBudgetVnd(profile.max_budget_vnd),
          availableWalletVnd: walletCheck.availableVnd,
          candidates: candidates.slice(0, MAX_LLM_CANDIDATES).map((c) => ({
            slug: c.event.slug,
            name: c.event.name,
            location: c.event.location ?? null,
            startsAt: c.event.startsAt ?? null,
            priceVnd: c.priceVnd,
            availableNumber: c.event.availableNumber ?? null,
          })),
        }),
      })
      const bySlug = new Map(candidates.map((c) => [c.event.slug, c]))
      const picked = []
      const seen = new Set()
      for (const item of result.output?.picks ?? []) {
        if (!item || seen.has(item.slug)) continue
        const candidate = bySlug.get(item.slug)
        if (!candidate) continue
        seen.add(item.slug)
        picked.push({ ...candidate, customReason: item.reason.trim() })
        if (picked.length >= MAX_UJ1_PER_RUN) break
      }
      return picked
    } catch (error) {
      logger?.warn?.(
        { err: error },
        'Workshop UJ1 LLM ranking failed, falling back to rule matcher',
      )
      return null
    }
  }

  async function evaluateUJ1ForSession(recipient, { events, now = new Date(), context }) {
    const { profile, watches, registrations, walletCheck } =
      context ?? (await readSessionContext(recipient, now))
    const keywords = Array.isArray(profile?.preferred_keywords) ? profile.preferred_keywords : []
    if (keywords.length === 0) return []

    const maxBudget = parseBudgetVnd(profile?.max_budget_vnd)
    const watchBySlug = new Map(watches.map((w) => [w.event_slug, w]))
    const activeRegSlugs = new Set(
      registrations
        .filter((r) => r.status !== 'cancelled' && r.status !== 'expired')
        .map((r) => r.event_slug),
    )

    const eligibleCandidates = []
    for (const event of events) {
      if (!event?.available) continue
      if (activeRegSlugs.has(event.slug)) continue

      const existingWatch = watchBySlug.get(event.slug)
      if (existingWatch?.state === 'dismissed' || existingWatch?.state === 'registered') continue
      if (existingWatch?.uj1_notified_at) continue

      const priceVnd = event.defaultPriceVnd
      if (!Number.isSafeInteger(priceVnd) || priceVnd < 0) continue
      if (maxBudget !== null && priceVnd > maxBudget) continue
      if (
        priceVnd > 0 &&
        (walletCheck.availableVnd === null || priceVnd > walletCheck.availableVnd)
      ) {
        continue
      }

      const calCheck = await evaluateEventAgainstCalendarAndTravel(pool, recipient, event, now)
      if (calCheck.status === 'overlap') continue

      eligibleCandidates.push({ event, existingWatch, priceVnd, calCheck })
    }

    if (eligibleCandidates.length === 0) return []

    const llmSelected = await rankWorkshopSuggestionsWithLlm({
      profile,
      walletCheck,
      candidates: eligibleCandidates,
    })

    const selected =
      llmSelected !== null
        ? llmSelected
        : eligibleCandidates
            .map((candidate) => ({
              ...candidate,
              prefMatch: matchesWorkshopPreference(candidate.event, profile),
            }))
            .filter((candidate) => candidate.prefMatch.matched)
            .slice(0, MAX_UJ1_PER_RUN)

    const notified = []
    for (const candidate of selected) {
      const { event, existingWatch, priceVnd, calCheck, customReason, prefMatch } = candidate
      const watchId = existingWatch?.id ?? randomUUID()
      let reason
      if (customReason) {
        const extra =
          calCheck.status === 'tight_transfer' || calCheck.status === 'ok_with_rain_warning'
            ? ` Lưu ý: ${calCheck.reason}.`
            : ''
        const suffix = customReason.includes('duyệt đăng ký')
          ? ''
          : ' Bấm mở thẻ để duyệt đăng ký 1 chạm.'
        reason = `${customReason}${extra}${suffix}`
      } else {
        const reasonParts = [
          `Hợp sở thích (${prefMatch.matchedKeywords.join(', ')})`,
          'lịch đang rảnh',
          priceVnd === 0
            ? 'vé miễn phí'
            : `vừa ví khả dụng (${new Intl.NumberFormat('vi-VN').format(walletCheck.availableVnd)} ₫)`,
        ]
        if (calCheck.status === 'tight_transfer' || calCheck.status === 'ok_with_rain_warning') {
          reasonParts.push(`lưu ý: ${calCheck.reason}`)
        }
        reason = `Gợi ý cho bạn: ${reasonParts.join(', ')}. Bấm mở thẻ để duyệt đăng ký 1 chạm.`
      }

      const result = await transaction(pool, async (client) => {
        const {
          rows: [savedWatch],
        } = await client.query(
          `INSERT INTO workshop_watches (
            id, recipient, event_slug, event_name, event_location, starts_at, ends_at,
            amount_vnd, state, last_reason, uj1_notified_at, last_available_number
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'suggested', $9, now(), $10)
          ON CONFLICT (recipient, event_slug) DO UPDATE SET
            event_name = EXCLUDED.event_name,
            event_location = EXCLUDED.event_location,
            starts_at = EXCLUDED.starts_at,
            ends_at = EXCLUDED.ends_at,
            amount_vnd = EXCLUDED.amount_vnd,
            last_reason = EXCLUDED.last_reason,
            uj1_notified_at = now(),
            last_available_number = EXCLUDED.last_available_number,
            updated_at = now()
          WHERE workshop_watches.uj1_notified_at IS NULL AND workshop_watches.state IN ('suggested', 'interested')
          RETURNING id`,
          [
            watchId,
            recipient,
            event.slug,
            event.name,
            event.location ?? null,
            event.startsAt ?? null,
            event.endsAt ?? null,
            priceVnd,
            reason,
            event.availableNumber ?? null,
          ],
        )
        if (!savedWatch) return
        const notice =
          (await notifications?.publishNotice?.(client, {
            sessionId: recipient,
            caseKind: 'workshop',
            caseId: savedWatch.id,
            title: `Gợi ý sự kiện hợp gu · ${event.name}`,
            body: reason,
            path: `/workshop/${savedWatch.id}`,
            dedupeKey: `workshop/${savedWatch.id}/uj1:${event.slug}`,
          })) ?? null
        return { watchId: savedWatch.id, eventSlug: event.slug, notice }
      })
      if (result) notified.push(result)
    }
    return notified
  }

  async function evaluateUJ2ForSession(recipient, { events, now = new Date(), context }) {
    const { watches, registrations, walletCheck } =
      context ?? (await readSessionContext(recipient, now))
    const eventBySlug = new Map(events.map((e) => [e.slug, e]))
    const activeRegSlugs = new Set(
      registrations
        .filter((r) => r.status !== 'cancelled' && r.status !== 'expired')
        .map((r) => r.event_slug),
    )

    const notified = []
    for (const watch of watches) {
      if (watch.state !== 'interested') continue
      if (watch.uj2_notified_at) continue
      if (activeRegSlugs.has(watch.event_slug)) continue

      const event = eventBySlug.get(watch.event_slug)
      if (!event || !event.available) continue
      if (
        typeof event.availableNumber !== 'number' ||
        event.availableNumber <= 0 ||
        event.availableNumber > 2
      ) {
        continue
      }

      const priceVnd = event.defaultPriceVnd
      if (!Number.isSafeInteger(priceVnd) || priceVnd < 0) continue
      if (
        priceVnd > 0 &&
        (walletCheck.availableVnd === null || priceVnd > walletCheck.availableVnd)
      ) {
        continue
      }

      const calCheck = await evaluateEventAgainstCalendarAndTravel(pool, recipient, event, now)
      if (calCheck.status === 'overlap') continue

      const body = `Sự kiện "${event.name}" bạn đang quan tâm chỉ còn ${event.availableNumber} chỗ thử cuối cùng. Lịch vẫn rảnh và ví khả dụng đủ chi trả — mở hồ sơ để chốt ngay.`
      const result = await transaction(pool, async (client) => {
        const updated = await client.query(
          `UPDATE workshop_watches
           SET event_name = $2, event_location = $3, starts_at = $4, ends_at = $5, amount_vnd = $6,
               last_reason = $7, uj2_notified_at = now(), last_available_number = $8, updated_at = now()
           WHERE id = $1 AND recipient = $9 AND state = 'interested' AND uj2_notified_at IS NULL`,
          [
            watch.id,
            event.name,
            event.location ?? null,
            event.startsAt ?? null,
            event.endsAt ?? null,
            priceVnd,
            body,
            event.availableNumber,
            recipient,
          ],
        )
        if (!updated.rowCount) return
        const notice =
          (await notifications?.publishNotice?.(client, {
            sessionId: recipient,
            caseKind: 'workshop',
            caseId: watch.id,
            title: `Sắp hết chỗ cuối · ${event.name}`,
            body,
            path: `/workshop/${watch.id}`,
            dedupeKey: `workshop/${watch.id}/uj2:${event.slug}`,
          })) ?? null
        return {
          watchId: watch.id,
          eventSlug: event.slug,
          availableNumber: event.availableNumber,
          notice,
        }
      })
      if (result) notified.push(result)
    }
    return notified
  }

  async function evaluateAnnouncementsForSession(recipient, { events = [], context } = {}) {
    if (!pool || !notifications?.publishNotice || !Array.isArray(events) || events.length === 0)
      return []
    const { watches, registrations } = context ?? (await readSessionContext(recipient))
    const activeRegBySlug = new Map()
    for (const reg of registrations) {
      if (
        (reg.status === 'pending' || reg.status === 'confirmed') &&
        !activeRegBySlug.has(reg.event_slug)
      ) {
        activeRegBySlug.set(reg.event_slug, reg)
      }
    }
    const interestedBySlug = new Map()
    for (const watch of watches) {
      if (watch.state === 'interested') interestedBySlug.set(watch.event_slug, watch)
    }

    const notified = []
    for (const event of events) {
      const announcement = typeof event?.announcement === 'string' ? event.announcement.trim() : ''
      if (!announcement) continue
      const target = activeRegBySlug.get(event.slug) ?? interestedBySlug.get(event.slug)
      if (!target) continue

      const digest = createHash('sha256').update(announcement).digest('hex').slice(0, 12)
      const notice = await notifications
        .publishNotice(pool, {
          sessionId: recipient,
          caseKind: 'workshop',
          caseId: target.id,
          title: `Thông báo BTC · ${event.name}`,
          body: announcement,
          path: `/workshop/${target.id}`,
          dedupeKey: `workshop/${target.id}/announcement:${digest}`,
        })
        .catch(() => null)
      if (notice?.created) {
        notified.push({ caseId: target.id, eventSlug: event.slug, notice })
      }
    }
    return notified
  }

  async function evaluateUJ4ForSession(recipient, { events = [], now = new Date() } = {}) {
    const eventBySlug = new Map((events ?? []).map((e) => [e.slug, e]))
    const { rows: registrations } = await pool.query(
      `SELECT * FROM workshop_registrations
       WHERE recipient = $1
         AND status IN ('pending', 'confirmed')
         AND starts_at IS NOT NULL
         AND starts_at > $2`,
      [recipient, now],
    )

    const alerts = []
    for (const rawReg of registrations) {
      let reg = rawReg
      const liveEvent = eventBySlug.get(reg.event_slug)
      if (liveEvent?.startsAt) {
        const regStartIso =
          reg.starts_at instanceof Date ? reg.starts_at.toISOString() : String(reg.starts_at)
        const regEndIso =
          reg.ends_at instanceof Date
            ? reg.ends_at.toISOString()
            : reg.ends_at
              ? String(reg.ends_at)
              : null
        const liveStartMs = Date.parse(liveEvent.startsAt)
        const liveEndMs = liveEvent.endsAt ? Date.parse(liveEvent.endsAt) : null
        const regEndMs = regEndIso ? Date.parse(regEndIso) : null
        const normalizedLiveEnd =
          liveEndMs !== null && Number.isFinite(liveEndMs) ? liveEndMs : null
        const normalizedRegEnd = regEndMs !== null && Number.isFinite(regEndMs) ? regEndMs : null
        const normalizedLiveLocation =
          typeof liveEvent.location === 'string' && liveEvent.location.trim()
            ? liveEvent.location.trim()
            : null
        const normalizedRegLocation =
          typeof reg.event_location === 'string' && reg.event_location.trim()
            ? reg.event_location.trim()
            : null
        const scheduleChanged =
          (Number.isFinite(liveStartMs) && liveStartMs !== Date.parse(regStartIso)) ||
          normalizedLiveEnd !== normalizedRegEnd ||
          normalizedLiveLocation !== normalizedRegLocation
        if (scheduleChanged) {
          const nextEndsAt = normalizedLiveEnd !== null ? liveEvent.endsAt : null
          const {
            rows: [updatedReg],
          } = await pool
            .query(
              `UPDATE workshop_registrations
             SET starts_at = $2,
                 ends_at = $3,
                 event_location = $4,
                 updated_at = now()
             WHERE id = $1
             RETURNING *`,
              [reg.id, liveEvent.startsAt, nextEndsAt, normalizedLiveLocation],
            )
            .catch(() => ({ rows: [] }))
          if (updatedReg) {
            reg = updatedReg
            const schedKey = `${liveEvent.startsAt}|${liveEvent.endsAt ?? ''}|${liveEvent.location ?? ''}`
            const schedHash = createHash('sha256').update(schedKey).digest('hex').slice(0, 12)
            await notifications
              ?.publishNotice?.(pool, {
                sessionId: recipient,
                caseKind: 'workshop',
                caseId: reg.id,
                title: `BTC cập nhật lịch · ${reg.event_name}`,
                body: `Ban tổ chức vừa cập nhật thời gian hoặc địa điểm mới trên Pretix. Mở hồ sơ để xem chi tiết.`,
                path: `/workshop/${reg.id}`,
                dedupeKey: `workshop/${reg.id}/schedule:${schedHash}`,
              })
              .catch(() => {})
          }
        }
      }
      const calCheck = await evaluateEventAgainstCalendarAndTravel(
        pool,
        recipient,
        {
          slug: reg.event_slug,
          name: reg.event_name,
          location: reg.event_location,
          startsAt: reg.starts_at instanceof Date ? reg.starts_at.toISOString() : reg.starts_at,
          endsAt: reg.ends_at instanceof Date ? reg.ends_at.toISOString() : reg.ends_at,
        },
        now,
      )

      if (calCheck.status !== 'overlap' && calCheck.status !== 'tight_transfer') {
        await pool
          .query(
            `UPDATE workshop_conflict_alerts SET resolved_at = now() WHERE registration_id = $1 AND resolved_at IS NULL`,
            [reg.id],
          )
          .catch(() => {})
        continue
      }

      const appt = calCheck.appointment
      const result = await transaction(pool, async (client) => {
        const {
          rows: [inserted],
        } = await client.query(
          `INSERT INTO workshop_conflict_alerts (
            id, recipient, registration_id, appointment_id, appointment_version,
            appointment_title, appointment_start_at, appointment_end_at, conflict_kind, reason
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          ON CONFLICT (registration_id, appointment_id, appointment_version) DO NOTHING RETURNING id`,
          [
            randomUUID(),
            recipient,
            reg.id,
            appt.id,
            appt.version,
            appt.title,
            appt.startAt ?? null,
            appt.endAt ?? null,
            calCheck.conflictKind,
            calCheck.reason,
          ],
        )
        if (!inserted) return
        const notice =
          (await notifications?.publishNotice?.(client, {
            sessionId: recipient,
            caseKind: 'workshop',
            caseId: reg.id,
            title: `Cảnh báo trùng lịch · ${reg.event_name}`,
            body: `${calCheck.reason} Mở hồ sơ để đổi suất, hủy giữ chỗ hoặc soạn tin báo bận họp.`,
            path: `/workshop/${reg.id}`,
            dedupeKey: `workshop/${reg.id}/uj4:${appt.id}:${appt.version}`,
          })) ?? null
        return {
          registrationId: reg.id,
          alertId: inserted.id,
          conflictKind: calCheck.conflictKind,
          notice,
        }
      })
      if (result) alerts.push(result)
    }
    return alerts
  }

  async function readCatalog(forceRefresh) {
    if (!pretix?.configured) return []
    try {
      const result = await pretix.listEvents({ forceRefresh })
      return result.events ?? []
    } catch (error) {
      logger?.warn?.(
        { errorName: error?.name },
        'Pretix events unavailable during proactive workshop scan',
      )
      return []
    }
  }

  async function evaluateSession(
    recipient,
    { forceRefresh = false, now = new Date(), events } = {},
  ) {
    if (!pool) return { uj1: [], uj2: [], uj4: [], announcements: [] }
    return withSessionLock(recipient, async () => {
      const catalog = events ?? (await readCatalog(forceRefresh))
      const context = catalog.length ? await readSessionContext(recipient, now) : undefined
      const [uj1, uj2, uj4, announcements] = (
        await Promise.allSettled([
          context ? evaluateUJ1ForSession(recipient, { events: catalog, now, context }) : [],
          context ? evaluateUJ2ForSession(recipient, { events: catalog, now, context }) : [],
          evaluateUJ4ForSession(recipient, { events: catalog, now }),
          context ? evaluateAnnouncementsForSession(recipient, { events: catalog, context }) : [],
        ])
      ).map((result) => {
        if (result.status === 'rejected') throw result.reason
        return result.value
      })
      return { uj1, uj2, uj4, announcements }
    })
  }

  async function sweepSessionPage({ after = null, signal } = {}) {
    const summary = { sessions: 0, failed: 0, uj1: 0, uj2: 0, uj4: 0, next: null }
    if (!pool) return summary
    signal?.throwIfAborted()
    let rows
    try {
      const res = await pool.query(
        `
        SELECT recipient FROM (
          (SELECT recipient FROM workshop_profiles
            WHERE ($1::uuid IS NULL OR recipient > $1) ORDER BY recipient LIMIT $2)
          UNION
          (SELECT DISTINCT owner_id AS recipient FROM agent_conversational_memories
            WHERE field = 'workshop.interests' AND deleted_at IS NULL AND ($1::uuid IS NULL OR owner_id > $1)
            ORDER BY owner_id LIMIT $2)
          UNION
          (SELECT DISTINCT recipient FROM workshop_watches
            WHERE state IN ('suggested', 'interested') AND ($1::uuid IS NULL OR recipient > $1)
            ORDER BY recipient LIMIT $2)
          UNION
          (SELECT DISTINCT recipient FROM workshop_registrations
            WHERE status IN ('pending', 'confirmed') AND ($1::uuid IS NULL OR recipient > $1)
            ORDER BY recipient LIMIT $2)
        ) active_recipients
        ORDER BY recipient LIMIT $2
      `,
        [after, scanPageSize + 1],
      )
      rows = res.rows
    } catch (error) {
      if (error?.code !== '42P01') throw error
      const res = await pool.query(
        `
        SELECT recipient FROM (
          (SELECT recipient FROM workshop_profiles
            WHERE ($1::uuid IS NULL OR recipient > $1) ORDER BY recipient LIMIT $2)
          UNION
          (SELECT DISTINCT recipient FROM workshop_watches
            WHERE state IN ('suggested', 'interested') AND ($1::uuid IS NULL OR recipient > $1)
            ORDER BY recipient LIMIT $2)
          UNION
          (SELECT DISTINCT recipient FROM workshop_registrations
            WHERE status IN ('pending', 'confirmed') AND ($1::uuid IS NULL OR recipient > $1)
            ORDER BY recipient LIMIT $2)
        ) active_recipients
        ORDER BY recipient LIMIT $2
      `,
        [after, scanPageSize + 1],
      )
      rows = res.rows
    }
    const page = rows.slice(0, scanPageSize)
    if (page.length === 0) return summary

    const events = await readCatalog(false)
    for (const { recipient } of page) {
      signal?.throwIfAborted()
      try {
        const outcome = await evaluateSession(recipient, { events })
        summary.uj1 += outcome.uj1.length
        summary.uj2 += outcome.uj2.length
        summary.uj4 += outcome.uj4.length
      } catch (error) {
        summary.failed++
        logger?.warn?.(
          { errorName: error?.name },
          'Workshop proactive scan could not evaluate a session',
        )
      }
    }
    summary.sessions = page.length
    summary.next = rows.length > scanPageSize ? page.at(-1).recipient : null
    return summary
  }

  return {
    evaluateSession,
    evaluateUJ1ForSession,
    evaluateUJ2ForSession,
    evaluateUJ4ForSession,
    evaluateAnnouncementsForSession,
    sweepSessionPage,
  }
}
