import { z } from 'zod'

export const ChatSkillCategorySchema = z.enum([
  'Chủ động',
  'Học tập',
  'Chi tiêu',
  'Lịch trình',
  'Giao tiếp',
  'Bộ nhớ',
  'Mở rộng',
  'Cá nhân',
])
export type ChatSkillCategory = z.infer<typeof ChatSkillCategorySchema>

export const ChatSkillSourceSchema = z.enum(['builtin', 'private'])
export type ChatSkillSource = z.infer<typeof ChatSkillSourceSchema>

export const PublicChatSkillSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    command: z.string().regex(/^\/[a-z0-9-]+$/),
    label: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(200),
    category: ChatSkillCategorySchema,
    requiresArgs: z.boolean(),
    argPlaceholder: z.string().trim().max(160).optional(),
    defaultPrompt: z.string().trim().min(1).max(400).optional(),
    source: ChatSkillSourceSchema.default('builtin'),
    recommendedTools: z.array(z.string().trim().min(1).max(80)).max(8).default([]),
    version: z.number().int().positive().optional(),
  })
  .strict()
export type PublicChatSkill = z.infer<typeof PublicChatSkillSchema>

export type ChatSkillDefinition = PublicChatSkill & {
  systemGuidance: string
}

export const BUILTIN_CHAT_SKILLS: readonly ChatSkillDefinition[] = [
  {
    id: 'briefing',
    command: '/briefing',
    label: 'Tổng hợp ưu tiên hôm nay',
    description: 'Quét lịch, deadline .ics 72h, hóa đơn 48h và mục tiêu đang canh',
    category: 'Chủ động',
    requiresArgs: false,
    defaultPrompt: 'Tổng hợp ưu tiên quan trọng nhất hôm nay trên toàn bộ dữ liệu hiện có.',
    source: 'builtin',
    recommendedTools: ['study_list_deadlines', 'calendar_read', 'expenses_summary', 'goal_manage'],
    systemGuidance:
      'Execute a cross-domain daily briefing. Read upcoming study deadlines (study_list_deadlines), calendar events (calendar_read), expense & recurring bill summary (expenses_summary), and active standing goals (goal_manage with action="list"). Present a crisp prioritized Vietnamese summary grouped by urgency (<=24h, <=72h, watch items), clearly label provenance and any missing/unverified data, and emit structured generic widgets where helpful. Never auto-execute L3 writes.',
  },
  {
    id: 'triage',
    command: '/triage',
    label: 'Chạy đánh giá chủ động ngay',
    description: 'Kích hoạt worth_acting_on() cho các Standing Goals đang hoạt động',
    category: 'Chủ động',
    requiresArgs: false,
    defaultPrompt: 'Chạy đánh giá triage ngay cho tất cả mục tiêu thường trực đang hoạt động.',
    source: 'builtin',
    recommendedTools: ['triage_run_now'],
    systemGuidance:
      'Call `triage_run_now` (with `force: true` unless the user specifies otherwise) to evaluate active standing goals across the 14-day digest. Summarize each goal outcome (`act`, `wait_until`, `silent`), reason, next check time if deferred, and cite provenance honestly. Never claim a simulated fixture is live.',
  },
  {
    id: 'study-plan',
    command: '/study-plan',
    label: 'Lập kế hoạch ôn tập & deadline',
    description: 'Đối chiếu deadline .ics với lịch trống để xếp khung giờ học hợp lý',
    category: 'Học tập',
    requiresArgs: false,
    defaultPrompt: 'Đối chiếu deadline học tập với lịch trống để lập kế hoạch học tập ưu tiên.',
    source: 'builtin',
    recommendedTools: ['study_list_deadlines', 'calendar_read', 'render_widget'],
    systemGuidance:
      'Call `study_list_deadlines` and `calendar_read` to compare open Moodle/.ics deadlines against upcoming calendar commitments. Build a realistic, prioritized Vietnamese study plan with concrete time blocks inside free windows. Clearly note missing calendar/sync data. Do NOT auto-write to external Google Calendar; only offer `calendar_propose_write` (L3 confirmation) if the user explicitly asks to book a block.',
  },
  {
    id: 'budget-check',
    command: '/budget-check',
    label: 'Soát ngân sách & hóa đơn',
    description: 'Phân tích mức dùng hạn mức tháng, hóa đơn 14 ngày và nguy cơ vượt trần',
    category: 'Chi tiêu',
    requiresArgs: false,
    defaultPrompt: 'Soát tiến độ ngân sách tháng này, hóa đơn 14 ngày tới và cảnh báo vượt trần.',
    source: 'builtin',
    recommendedTools: ['expenses_summary'],
    systemGuidance:
      'Call `expenses_summary` to retrieve real monthly spending, income, budget utilization, and upcoming recurring bills. Highlight exact VND amounts, remaining headroom (or projected overrun when bills hit), top spending categories, and concrete adjustment suggestions. Never fabricate transactions or balances.',
  },
  {
    id: 'log-expense',
    command: '/log-expense',
    label: 'Ghi nhanh chi tiêu / thu nhập',
    description: 'Phân tích số tiền VND, loại giao dịch và ghi vào sổ chi tiêu',
    category: 'Chi tiêu',
    requiresArgs: true,
    argPlaceholder: 'VD: 45k ăn trưa hôm nay hoặc +2tr lương thực tập',
    source: 'builtin',
    recommendedTools: ['expenses_log', 'expenses_summary'],
    systemGuidance:
      'Parse the user transaction into `amountVnd` (positive integer VND; e.g. 45k=45000, 2tr=2000000), `kind` (`expense` or `income`), `category`, and `note`. If amount or kind is genuinely ambiguous, ask a concise clarifying question BEFORE calling `expenses_log`. Once logged, report the saved entry clearly and mention any budget threshold alert returned by the tool.',
  },
  {
    id: 'schedule',
    command: '/schedule',
    label: 'Đề xuất lịch hẹn (L3 an toàn)',
    description: 'Kiểm tra trùng lịch rồi tạo thẻ xác nhận ghi lịch trước khi lưu',
    category: 'Lịch trình',
    requiresArgs: true,
    argPlaceholder: 'VD: Họp nhóm SE373 15h-16h ngày mai tại B3.12',
    source: 'builtin',
    recommendedTools: ['calendar_read', 'calendar_propose_write'],
    systemGuidance:
      'First call `calendar_read` to inspect existing events for possible conflicts. Extract title, startAt/endAt (ISO-8601 with +07:00 Vietnam offset using the current local time), and location. If the date/time is missing or ambiguous, ask before proposing. Emit an L3 HITL confirmation card via `calendar_propose_write` — never claim the event is already written to Google Calendar until the user explicitly approves it.',
  },
  {
    id: 'draft-zalo',
    command: '/draft-zalo',
    label: 'Soạn tin nhắn nháp (1-chạm Copy)',
    description: 'Tạo bản nháp tự nhiên cho Zalo/Telegram/Email, không bao giờ tự gửi',
    category: 'Giao tiếp',
    requiresArgs: true,
    argPlaceholder: 'VD: Nhắn nhóm CS329 xin dời họp sang 20h tối nay',
    source: 'builtin',
    recommendedTools: ['zalo_draft_message'],
    systemGuidance:
      'Draft a concise, natural Vietnamese (or requested language) message matching the recipient tone and context, then call `zalo_draft_message` so the user gets a safe 1-click Copy card. Never auto-send messages; clearly remind the user this is a draft awaiting their manual send (or L3 approval if they later ask for a connected local MCP send tool).',
  },
  {
    id: 'goal',
    command: '/goal',
    label: 'Quản lý mục tiêu thường trực',
    description: 'Tạo, xem, tạm dừng hoặc cập nhật Standing Goal để PAPA tự canh',
    category: 'Chủ động',
    requiresArgs: true,
    argPlaceholder: 'VD: Canh deadline đồ án dưới 48h hoặc liệt kê mục tiêu đang canh',
    source: 'builtin',
    recommendedTools: ['goal_manage'],
    systemGuidance:
      'Use `goal_manage` (`list`, `create`, `update`, or `delete`) based on the user request. Choose an accurate `domain` (`study`, `finance`, `personal`, `mcp`, `os`, `system`) and `priority`. Confirm the persisted goal state and explain how PAPA will re-check it safely.',
  },
  {
    id: 'remember',
    command: '/remember',
    label: 'Ghi nhớ / quên sở thích lâu dài',
    description: 'Lưu, cập nhật hoặc xóa thông tin cá nhân qua các phiên (chặn mật khẩu/OTP)',
    category: 'Bộ nhớ',
    requiresArgs: true,
    argPlaceholder: 'VD: Mình đi xe máy từ Thủ Đức, thích trả lời ngắn gọn',
    source: 'builtin',
    recommendedTools: ['memory_manage'],
    systemGuidance:
      'Respect the AI Memory privacy toggle strictly. When enabled, use `memory_manage` (`list`, `remember`, or `forget`) across the supported preference fields (`personal.transport`, `personal.origin`, `personal.communication_style`, `personal.routine`, `study.focus_hours`, `study.courses`, `finance.savings_goal`). Never store API keys, passwords, OTPs, bank accounts, or secrets. Confirm exactly what was updated or forgotten.',
  },
  {
    id: 'mcp',
    command: '/mcp',
    label: 'Truy vấn công cụ MCP đã kết nối',
    description: 'Tìm kiếm BM25 công cụ trên OS Companion, Moodle, GitHub, Spotify, Obsidian…',
    category: 'Mở rộng',
    requiresArgs: true,
    argPlaceholder: 'VD: Kiểm tra thông báo mới từ OS Companion hoặc PR GitHub',
    source: 'builtin',
    recommendedTools: ['discover_mcp_tools', 'invoke_mcp_tool'],
    systemGuidance:
      'Always call `discover_mcp_tools` first to locate matching tools on enabled MCP servers. If no relevant server/tool is connected, state that honestly and tell the user they can connect it in Kết nối & BYOK. Read-only (L0) tools run directly via `invoke_mcp_tool`; L1/L3 mutating tools ALWAYS queue an HITL confirmation card — never bypass confirmation.',
  },
]

export function toPublicChatSkill(skill: ChatSkillDefinition): PublicChatSkill {
  return {
    id: skill.id,
    command: skill.command,
    label: skill.label,
    description: skill.description,
    category: skill.category,
    requiresArgs: skill.requiresArgs,
    ...(skill.argPlaceholder ? { argPlaceholder: skill.argPlaceholder } : {}),
    ...(skill.defaultPrompt ? { defaultPrompt: skill.defaultPrompt } : {}),
    source: skill.source,
    recommendedTools: [...skill.recommendedTools],
    ...(skill.version !== undefined ? { version: skill.version } : {}),
  }
}

export const BUILTIN_CHAT_SKILLS_PUBLIC: readonly PublicChatSkill[] =
  BUILTIN_CHAT_SKILLS.map(toPublicChatSkill)

export function getBuiltinChatSkillById(id: string | null | undefined): ChatSkillDefinition | null {
  if (!id) return null
  const normalized = id.trim().toLowerCase()
  return BUILTIN_CHAT_SKILLS.find((skill) => skill.id === normalized) ?? null
}

/**
 * Pure slash-command syntax parser: matches only an explicit leading `/command`
 * against registered skills. Never infers intent from natural-language prose.
 */
export function parseLeadingSlashSkill<T extends Pick<PublicChatSkill, 'id' | 'command'>>(
  rawText: string,
  skills: readonly T[],
): { skill: T; args: string } | null {
  const trimmed = rawText.trimStart()
  if (!trimmed.startsWith('/')) return null
  const match = /^(\/[a-z0-9-]+)(?:\s+([\s\S]*))?$/i.exec(trimmed)
  if (!match) return null
  const command = match[1].toLowerCase()
  const args = (match[2] ?? '').trim()
  const skill = skills.find((item) => item.command.toLowerCase() === command)
  if (!skill) return null
  return { skill, args }
}
