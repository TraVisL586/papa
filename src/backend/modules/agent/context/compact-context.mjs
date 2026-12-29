import { generateText } from 'ai'

const MAX_SUMMARY_CHARS = 500

export function sanitizeTextForCompaction(text) {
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

export function sanitizeSummaryOutput(summary) {
  const cleanLine = (text) =>
    sanitizeTextForCompaction(text)
      .replace(
        /(?:s[ốo]\s*d[ưươ]\s*(?:v[íi]\s*(?:th[ửu])?)?|v[íi]\s*th[ửu]\s*(?:c[òo]n|hi[ệe]n\s*c[óo]))\s*(?:l[àa]|c[òo]n|:)?\s*\d[\d.,\s]*(?:đ|₫|vnd|d|k|ngh[ìi]n|ng[àa]n|tri[ệe]u)?/gi,
        '',
      )
      .replace(
        /\b(?:t[ồo]n\s*kho|c[òo]n\s*t[ồo]n)\s*(?:l[àa]|:)?\s*\d+\s*(?:g[óo]i|h[ộo]p|c[áa]i|ch[ỗo])?(?:\s*(?:ở|o|tại|tai)\s+[^.;,\n]+)?/gi,
        '',
      )
      .replace(/\s{2,}/g, ' ')
      .trim()
  const lines = String(summary ?? '')
    .split(/\r?\n/)
    .map(cleanLine)
    .filter(Boolean)
    .slice(0, 5)
  const joined = lines.length ? lines.join('\n') : cleanLine(summary)
  return joined.slice(0, MAX_SUMMARY_CHARS).trim()
}

export function buildCompactionInput(olderTurns) {
  return olderTurns.map((turn, idx) => {
    const route = turn?.response?.route ?? 'general'
    const domains = Array.isArray(turn?.response?.tasks)
      ? turn.response.tasks.map((t) => t.domain)
      : undefined
    const entry = {
      turn: idx + 1,
      route,
      ...(domains?.length ? { domains } : {}),
      user: sanitizeTextForCompaction(turn?.message).slice(0, 240),
    }
    if (route === 'shopping' || domains?.includes('shopping')) {
      const recipeName =
        turn?.response?.shopping?.recipe?.name ?? turn?.response?.shopping?.ingredients?.name
      if (recipeName) entry.shoppingTopic = String(recipeName).slice(0, 100)
    }
    if (route === 'workshop' || domains?.includes('workshop')) {
      const events = Array.isArray(turn?.response?.widgets)
        ? turn.response.widgets
            .filter((w) => w?.type === 'workshop.event_suggestions')
            .flatMap((w) => w.data?.events ?? [])
            .map((e) => e?.name)
            .filter(Boolean)
            .slice(0, 3)
        : []
      if (events.length) entry.workshopTopics = events
    }
    // Deliberately exclude personal calendar response details, wallet balances, and old stock numbers.
    return entry
  })
}

export async function compactConversationHistory({
  model,
  olderTurns,
  existingSummary = null,
  signal,
}) {
  if (!model || !Array.isArray(olderTurns) || !olderTurns.length) return ''
  const lastTurnId = existingSummary?.lastTurnId ?? null
  const lastIdx =
    lastTurnId !== null && lastTurnId !== ''
      ? olderTurns.findLastIndex((turn) => turn?.id === lastTurnId)
      : -1
  const hasValidSummary = Boolean(existingSummary?.summary?.trim())
  if (lastIdx === olderTurns.length - 1 && hasValidSummary) return existingSummary.summary
  const hasTurnIds = olderTurns.some((turn) => turn?.id != null && turn.id !== '')
  const deltaStart = !hasValidSummary
    ? 0
    : lastIdx >= 0
      ? lastIdx + 1
      : (!lastTurnId || !hasTurnIds) &&
          existingSummary?.coveredCount &&
          existingSummary.coveredCount < olderTurns.length
        ? existingSummary.coveredCount
        : 0
  const sliceToCompact = buildCompactionInput(olderTurns.slice(deltaStart))
  if (!sliceToCompact.length) return hasValidSummary ? existingSummary.summary : ''

  const result = await generateText({
    model,
    maxRetries: 0,
    maxOutputTokens: 260,
    providerOptions: { google: { thinkingConfig: { thinkingLevel: 'low' } } },
    abortSignal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(12_000)])
      : AbortSignal.timeout(12_000),
    system: [
      'Bạn là bộ nén ngữ cảnh ngắn gọn cho PAPA (tiếng Việt).',
      'Tóm tắt 3–5 dòng ngắn (tối đa 500 ký tự) các ý chính của phần hội thoại cũ.',
      'CHỈ giữ: (1) mục tiêu chính trong phiên, (2) ràng buộc tạm thời người dùng nêu (ví dụ điểm xuất phát hôm nay, số khách, số mẻ, món đang làm), (3) chủ đề/miền đã xử lý.',
      'TUYỆT ĐỐI LOẠI BỎ: số dư ví, hóa đơn, giờ lịch cụ thể từ Google Calendar, số lượng tồn kho cũ, và mọi PII (email, SĐT, CCCD, mật khẩu).',
      'Không bịa thêm thông tin ngoài dữ liệu đầu vào.',
    ].join(' '),
    prompt: JSON.stringify({
      ...(hasValidSummary ? { previousSummary: existingSummary.summary } : {}),
      olderTurns: sliceToCompact,
    }),
  })
  return sanitizeSummaryOutput(result.text)
}
