import { generateText, Output, type LanguageModel } from 'ai'
import { z } from 'zod'
import { outlets } from '../../shopping/journey.mjs'
import type { AdaptiveFlow } from './ops-trace.ts'

export const taskMemoryFields = [
  'shopping.allergy_diet',
  'shopping.taste',
  'shopping.equipment',
  'shopping.branch',
  'personal.transport',
  'personal.origin',
  'workshop.interests',
  'workshop.schedule',
  'workshop.budget',
] as const

export type TaskMemoryField = (typeof taskMemoryFields)[number]

export type TaskMemoryEvidence = {
  turnId: string
  conversationId: string
  quote: string
}

export type TaskMemoryCandidate = {
  field: TaskMemoryField
  value: string
  quote: string
}

const branchNames = outlets.map(([name]) => name)

const plain = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replaceAll('đ', 'd')
    .replace(/\s+/g, ' ')
    .trim()

const SHOPPING_PREFERENCE_CUE_RE =
  /\b(di ung|kieng|an chay|thuan chay|khong an|khong uong|khong dung|it ngot|khong duong|it beo|khau vi|thich an|thich uong|thich lam|ua|hay dung|dung cu|co san|lo nuong|noi chien|noi hap|may danh trung|may tron bot|may xay|lo \d+l|khuon)\b/
const SHOPPING_BRANCH_CUE_RE =
  /\b(chi nhanh quen|hay mua o|hay ghe|tien ghe|gan nha|abby\s+(?:thu duc|phan huy thuc|no trang long|nguyen oanh|van quan|hoang quoc viet|quan 7))\b/
const PERSONAL_STRONG_CUE_RE =
  /\b(hay di|thuong di|thich di|chon di|se di|uu tien|phuong tien|di bo|xe buyt|xe may|xe dap|xe hoi|taxi|metro|tau dien|o to|tu lai|xuat phat tu|xuat phat o|don o|nha o|nha minh|minh o|toi o|cho o|khu vuc)\b/
const PERSONAL_FLOW_CUE_RE =
  /\b(hay di|thuong di|thich di|chon di|se di|phuong tien|di bo|xe buyt|xe may|xe dap|xe hoi|taxi|metro|tau dien|o to|tu lai|xuat phat tu|xuat phat o|don o|nha o|nha minh|minh o|toi o|cho o|khu vuc)\b/
const PERSONAL_AREA_CUE_RE =
  /\b(quan \d+|thu duc|binh thanh|phu nhuan|go vap|tan binh|thao dien|phu my hung)\b/
const EVENT_TOPIC_TERMS =
  'su kien|workshop|hoi thao|concert|liveshow|nhac song|acoustic|indie|jazz|kich|san khau|hai doc thoai|stand ?up|comedy|trien lam|festival|hoa nhac|the thao|watch party|lam gom|ve tranh|ve mau nuoc|lam nen|cam hoa|pha che|lam banh|thu cong|ky hoa'
const WORKSHOP_CUE_A_RE = new RegExp(
  `\\b(${EVENT_TOPIC_TERMS})\\b.*\\b(thich|quan tam|me|hay di|hay xem|ranh|cuoi tuan|thu bay|chu nhat|buoi sang|buoi chieu|buoi toi|duoi \\d+|tam \\d+|ngan sach)\\b`,
)
const WORKSHOP_CUE_B_RE = new RegExp(
  `\\b(thich|quan tam|me|hay di|hay xem|hay ranh|ranh vao|ngan sach|tam gia|tam)\\b.*\\b(${EVENT_TOPIC_TERMS}|cuoi tuan|thu bay|chu nhat|buoi sang|buoi chieu|buoi toi|\\d+\\s*(?:k|nghin|ngan|trieu))\\b`,
)
const WORKSHOP_TOPIC_RE = new RegExp(
  `\\b(${EVENT_TOPIC_TERMS}|cuoi tuan|thu bay|chu nhat|buoi sang|buoi chieu|buoi toi)\\b`,
)
const WALLET_QUERY_RE =
  /\b(vi thu|vi dien tu|vi minh|vi toi|trong vi|vi con|so du|tai khoan|hoa don|tien dien|tien nuoc|khoan ung|hoan coc|doi soat|chuyen khoan)\b/

const VALID_FLOWS = new Set<AdaptiveFlow>(['shopping', 'finance', 'personal', 'workshop'])
const FLOW_ORDER: readonly Exclude<AdaptiveFlow, 'general'>[] = [
  'shopping',
  'finance',
  'personal',
  'workshop',
]

function hasPersonalCue(text: string, forFlow = false): boolean {
  if ((forFlow ? PERSONAL_FLOW_CUE_RE : PERSONAL_STRONG_CUE_RE).test(text)) return true
  const withoutAbbyBranch = text.replace(
    /\babby\s+(?:thu duc|phan huy thuc|no trang long|nguyen oanh|van quan|hoang quoc viet|quan 7)\b/g,
    ' ',
  )
  return PERSONAL_AREA_CUE_RE.test(withoutAbbyBranch)
}

export function taskMemoryFlowsForFields(fields: readonly TaskMemoryField[]): AdaptiveFlow[] {
  const found = new Set<Exclude<AdaptiveFlow, 'general'>>()
  for (const field of fields) {
    const prefix = field.split('.')[0]
    if (VALID_FLOWS.has(prefix as AdaptiveFlow)) {
      found.add(prefix as Exclude<AdaptiveFlow, 'general'>)
    }
  }
  const ordered = FLOW_ORDER.filter((flow) => found.has(flow))
  return ordered.length ? ordered : ['general']
}

export function inferTaskMemoryFlows({
  message,
  route,
  domains,
}: {
  message: string
  route?: string
  domains?: readonly string[]
}): AdaptiveFlow[] {
  const text = plain(message ?? '')
  const detected = new Set<Exclude<AdaptiveFlow, 'general'>>()
  if (SHOPPING_PREFERENCE_CUE_RE.test(text) || SHOPPING_BRANCH_CUE_RE.test(text)) {
    detected.add('shopping')
  }
  if (hasPersonalCue(text, true)) {
    detected.add('personal')
  }
  if (
    WORKSHOP_CUE_A_RE.test(text) ||
    (WORKSHOP_CUE_B_RE.test(text) && WORKSHOP_TOPIC_RE.test(text))
  ) {
    detected.add('workshop')
  }
  if (detected.size) {
    return FLOW_ORDER.filter((flow) => detected.has(flow))
  }
  if (route && VALID_FLOWS.has(route as AdaptiveFlow)) {
    return [route as Exclude<AdaptiveFlow, 'general'>]
  }
  if (domains?.length) {
    const fromDomains = FLOW_ORDER.filter((flow) => domains.includes(flow))
    if (fromDomains.length) return fromDomains
  }
  return ['general']
}

export function redactPiiForMemory(text: string): string {
  return String(text ?? '')
    .normalize('NFC')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/(?:\+?84|0)(?:[\s.-]?\d){8,10}\b/g, '[sdt]')
    .replace(/\b\d{9,12}\b/g, '[ma-so]')
    .replace(
      /\b(?:m[ậa]t\s*kh[ẩa]u|password|pass|m[ãa]\s*otp|otp|stk|s[ốo]\s*t[àa]i\s*kho[ảa]n|cccd|cmnd)\s*(?:l[àa]|:|=)?\s*[^\s,;]+/gi,
      '[bao-mat]',
    )
    .replace(/\s+/g, ' ')
    .trim()
}

export function shouldExtractTaskMemory({
  message,
  route,
  tasks,
  source,
}: {
  message: string
  route?: string
  tasks?: Array<{ domain?: string; status?: string }>
  source?: string
}): boolean {
  if (!message || source === 'fast-path' || source === 'decision') return false
  const eligibleDomains = new Set(['shopping', 'finance', 'personal', 'workshop'])
  const domainOk =
    (route && eligibleDomains.has(route)) ||
    (route === 'general' &&
      (!tasks?.length || tasks.some((t) => t?.domain && eligibleDomains.has(t.domain))))
  if (!domainOk) return false

  const trimmed = message.trim()
  if (trimmed.length < 10) return false
  const text = plain(trimmed)

  // Reject pure greeting, short acks, or pure lookup questions without personal statements.
  if (
    /^(?:hi|hello|hey|chao|xin chao|ok|okay|u|uh|uhm|co|khong|duoc|xem di|lam di|kiem tra di|cai thu \d+|cai dau tien)[!.? ]*$/.test(
      text,
    )
  ) {
    return false
  }

  const hasShoppingCue = SHOPPING_PREFERENCE_CUE_RE.test(text) || SHOPPING_BRANCH_CUE_RE.test(text)
  const hasPersonal = hasPersonalCue(text)
  const hasWorkshop = WORKSHOP_CUE_A_RE.test(text) || WORKSHOP_CUE_B_RE.test(text)

  // Pure wallet/bill questions in finance route without explicit non-wallet preference cues should not trigger extraction.
  if (
    route === 'finance' &&
    WALLET_QUERY_RE.test(text) &&
    !hasShoppingCue &&
    !hasPersonal &&
    !WORKSHOP_TOPIC_RE.test(text)
  ) {
    return false
  }

  // Must contain at least one task-scoped personal preference / constraint / equipment / habit / origin / schedule cue.
  const hasDurableTaskCue = hasShoppingCue || hasPersonal || hasWorkshop
  if (!hasDurableTaskCue) return false

  // Pure lookup questions that just happen to mention a keyword without stating a personal profile fact:
  const pureLookup =
    /^(?:tim|xem|kiem tra|tra|cho xem|hoi|gia|bao nhieu|con hang|con cho|may gio|khi nao|o dau)\b[^,.;]*\?$/.test(
      text,
    ) &&
    !/\b(minh|toi|em|nha minh|nha toi)\s+(?:bi|co|hay|thich|thuong|o|ranh|di|khong an|kieng)\b/.test(
      text,
    )
  if (pureLookup) return false

  return true
}

const candidateSchema = z.object({
  items: z
    .array(
      z.object({
        field: z.enum(taskMemoryFields),
        value: z.string().trim().min(1).max(160),
        quote: z.string().trim().min(2).max(200),
      }),
    )
    .max(4),
})

const FORBIDDEN_VALUE_RE =
  /@|\b0\d{8,10}\b|\+84|\b\d{9,12}\b|\b(?:cccd|cmnd|mat khau|password|otp|stk|so tai khoan|so du|tai khoan ngan hang|vi thu con|vi dien tu|tai khoan|so tien trong vi|sdt|so dien thoai)\b|\[(?:email|sdt|ma-so|bao-mat)\]/i
const TRANSIENT_MOOD_RE =
  /\b(?:hom nay met|hoi met|buon qua|chan qua|stress|met moi|tuc gian|vui qua|khoc|co don)\b/i
const ONE_OFF_TURN_FACT_RE =
  /\b(?:hom nay nha|nha con \d+|lam \d+ me|chieu nay|toi nay|ngay mai|sang mai)\b/i

function normalizeBranchValue(value: string): string | null {
  const norm = plain(value)
  if (/\b(?:quan 7|q\.?\s*7|phan huy thuc)\b/.test(norm)) return 'Phan Huy Thực'
  const matched = branchNames.find((name) => norm.includes(plain(name)))
  return matched ?? null
}

function quoteMatchesMessage(quote: string, redactedMessage: string): boolean {
  const cleanQuote = plain(quote)
  const cleanMsg = plain(redactedMessage)
  if (!cleanQuote || !cleanMsg) return false
  if (cleanMsg.includes(cleanQuote)) return true
  const tokens = cleanQuote.split(' ').filter((t) => t.length >= 2)
  if (!tokens.length) return false
  const hits = tokens.filter((t) => cleanMsg.includes(t)).length
  return hits / tokens.length >= 0.65
}

export function validateTaskMemoryCandidate(
  candidate: TaskMemoryCandidate,
  redactedMessage: string,
): TaskMemoryCandidate | null {
  if (!taskMemoryFields.includes(candidate.field)) return null
  if (FORBIDDEN_VALUE_RE.test(candidate.value) || FORBIDDEN_VALUE_RE.test(candidate.quote))
    return null
  if (
    FORBIDDEN_VALUE_RE.test(plain(candidate.value)) ||
    FORBIDDEN_VALUE_RE.test(plain(candidate.quote))
  )
    return null
  const value = redactPiiForMemory(candidate.value).slice(0, 160)
  const quote = redactPiiForMemory(candidate.quote).slice(0, 200)
  if (!value || !quote) return null
  if (FORBIDDEN_VALUE_RE.test(value) || FORBIDDEN_VALUE_RE.test(quote)) return null
  if (TRANSIENT_MOOD_RE.test(plain(value))) return null
  if (candidate.field !== 'workshop.schedule' && ONE_OFF_TURN_FACT_RE.test(plain(value)))
    return null
  if (!quoteMatchesMessage(quote, redactedMessage)) return null

  if (candidate.field === 'shopping.branch') {
    const branch = normalizeBranchValue(value)
    if (!branch) return null
    return { field: candidate.field, value: branch, quote }
  }

  return { field: candidate.field, value, quote }
}

export async function extractTaskMemory({
  model,
  message,
  route,
  domains,
  signal,
}: {
  model: LanguageModel
  message: string
  route?: string
  domains?: string[]
  signal?: AbortSignal
}): Promise<TaskMemoryCandidate[]> {
  const redacted = redactPiiForMemory(message)
  if (!redacted) return []

  const result = await generateText({
    model,
    maxRetries: 0,
    maxOutputTokens: 320,
    output: Output.object({ schema: candidateSchema }),
    providerOptions: { google: { thinkingConfig: { thinkingLevel: 'low' } } },
    abortSignal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(12_000)])
      : AbortSignal.timeout(12_000),
    system: [
      'Bạn trích xuất thông tin cá nhân DÀI HẠN phục vụ trực tiếp cho các tính năng của PAPA từ DUY NHẤT câu nhắn của người dùng.',
      'CHỈ được ghi các field nằm trong whitelist 3 nhóm:',
      '- shopping.allergy_diet: dị ứng, kiêng khem ăn uống (vd: "Dị ứng đậu phộng", "Ăn chay").',
      '- shopping.taste: khẩu vị lâu dài (vd: "Ít ngọt", "Thích matcha đậm").',
      '- shopping.equipment: dụng cụ làm bếp sẵn có lâu dài (vd: "Có lò nướng và máy đánh trứng").',
      '- shopping.branch: chi nhánh Abby quen (chỉ trong: Thủ Đức, Phan Huy Thực, Nơ Trang Long, Nguyễn Oanh, Văn Quán, Hoàng Quốc Việt).',
      '- personal.transport: phương tiện di chuyển ưu tiên (vd: "Xe buýt", "Xe máy", "Metro", "Đi bộ").',
      '- personal.origin: điểm xuất phát / khu vực đón xe quen (vd: "Quận 1", "Thảo Điền").',
      '- workshop.interests: chủ đề sự kiện yêu thích như concert, nhạc sống, acoustic, kịch nói, hài stand-up, triển lãm, hội thảo, thể thao, workshop (vd: "Concert acoustic indie, hài stand-up, làm gốm").',
      '- workshop.schedule: khung giờ hay rảnh đi sự kiện (vd: "Sáng thứ 7 và Chủ nhật").',
      '- workshop.budget: tầm ngân sách sự kiện (vd: "Dưới 300.000 ₫").',
      'CẤM TUYỆT ĐỐI: tâm sự/cảm xúc nhất thời (mệt, buồn, stress), PII (SĐT, email, CCCD, mật khẩu), số dư ví, dữ kiện đơn lẻ chỉ cho 1 lượt (như "hôm nay nhà có 2 quả trứng", "làm 2 mẻ hôm nay").',
      'Nếu không có thông tin lâu dài nào đạt chuẩn whitelist, trả {"items":[]}. quote phải là đoạn trích ngắn đúng từ userMessage.',
    ].join('\n'),
    prompt: JSON.stringify({
      userMessage: redacted,
      route: route ?? 'general',
      ...(domains?.length ? { domains } : {}),
    }),
  })

  const items = result.output?.items ?? []
  const validated: TaskMemoryCandidate[] = []
  const seenFields = new Set<TaskMemoryField>()
  for (const item of items) {
    const clean = validateTaskMemoryCandidate(item, redacted)
    if (!clean || seenFields.has(clean.field)) continue
    seenFields.add(clean.field)
    validated.push(clean)
  }
  return validated
}
