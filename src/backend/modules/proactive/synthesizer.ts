import { createHash } from 'node:crypto'
import type { BriefingCitation } from '../../../shared/proactive.ts'
import { computeExpenseSummary } from '../expenses/service.ts'
import { isUuid, type DbQueryable } from './signal-bus.ts'

export type EvidenceDigest = {
  textDigest: string
  evidenceHash: string
  generatedAt: string
  counts: {
    calendarEvents: number
    studyDeadlines: number
    upcomingBills: number
    osNotifications: number
    connectedMcpServers: number
    mcpTools: number
  }
  citationsAvailable: BriefingCitation[]
  gapsDetected: string[]
  connectedPresets: string[]
  structured: {
    calendarEvents: Array<{
      id: string
      title: string
      startAt: string | null
      endAt: string | null
      location: string | null
      status: string
    }>
    studyDeadlines: Array<{
      id: string
      courseName: string
      title: string
      dueAt: string
      hoursLeft: number
      sourceLabel: string
    }>
    expenses: {
      monthKey: string
      expenseVnd: number
      budgetLimitVnd: number | null
      budgetUtilizationPct: number | null
      upcomingBillsTotalVnd: number
      upcomingBills: Array<{ id: string; label: string; amountVnd: number; nextDueDate: string }>
    } | null
    osNotifications: Array<{
      id: string
      appName: string
      groupLabel: string | null
      title: string
      bodyPreview: string
      receivedAt: string
    }>
    recentChatSnippets: Array<{
      message: string
      answerSnippet: string
      createdAt: string
    }>
    mcpServers: Array<{
      id: string
      slug: string
      name: string
      presetId: string | null
      toolCount: number
    }>
  }
}

function formatVnd(amount: number): string {
  return `${Math.round(amount).toLocaleString('vi-VN')}đ`
}

function formatVnTime(iso: string | null): string {
  if (!iso) return 'chưa rõ giờ'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) {
    return iso
      .replace(/\s+/g, ' ')
      .replace(/[<>]/g, (ch) => (ch === '<' ? '‹' : '›'))
      .trim()
      .slice(0, 60)
  }
  return new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(new Date(ms))
}

function bucketHoursLeft(hoursLeft: number): string {
  if (hoursLeft <= 6) return '<=6h'
  if (hoursLeft <= 24) return '<=24h'
  if (hoursLeft <= 48) return '<=48h'
  if (hoursLeft <= 72) return '<=72h'
  return '>72h'
}

export async function buildEvidenceDigest(
  db: DbQueryable,
  ownerId: string,
  opts: { now?: Date; linkedSources?: readonly string[] } = {},
): Promise<EvidenceDigest> {
  const now = opts.now ?? new Date()
  const nowMs = now.getTime()
  const sourceFilter =
    opts.linkedSources && opts.linkedSources.length > 0
      ? new Set(opts.linkedSources.map((s) => s.toLowerCase()))
      : null

  const wants = (...keys: string[]) => !sourceFilter || keys.some((k) => sourceFilter.has(k))

  const {
    rows: [presence],
  } = await db.query<{
    has_appts: boolean
    has_study: boolean
    has_expenses: boolean
    has_os_notif: boolean
    has_mcp: boolean
    has_chat: boolean
  }>(
    `SELECT
       to_regclass('public.appointment_cases') IS NOT NULL AS has_appts,
       to_regclass('public.study_deadlines') IS NOT NULL AS has_study,
       to_regclass('public.expense_entries') IS NOT NULL AS has_expenses,
       to_regclass('public.os_notification_events') IS NOT NULL AS has_os_notif,
       to_regclass('public.mcp_servers') IS NOT NULL AS has_mcp,
       to_regclass('public.agent_chat_turns') IS NOT NULL AS has_chat`,
  )

  const calendarEvents: EvidenceDigest['structured']['calendarEvents'] = []
  const studyDeadlines: EvidenceDigest['structured']['studyDeadlines'] = []
  let expenses: EvidenceDigest['structured']['expenses'] = null
  const osNotifications: EvidenceDigest['structured']['osNotifications'] = []
  const recentChatSnippets: EvidenceDigest['structured']['recentChatSnippets'] = []
  const mcpServers: EvidenceDigest['structured']['mcpServers'] = []
  const citationsAvailable: BriefingCitation[] = []
  const gapsDetected: string[] = []

  if (wants('calendar', 'personal', 'appointments')) {
    if (presence?.has_appts && isUuid(ownerId)) {
      const { rows } = await db.query<{ id: string; event: Record<string, unknown> }>(
        `SELECT id, event FROM appointment_cases
         WHERE recipient = $1::uuid
         ORDER BY updated_at DESC
         LIMIT 25`,
        [ownerId],
      )
      const horizonMs = nowMs + 14 * 24 * 3_600_000
      for (const row of rows) {
        const ev = row.event ?? {}
        if (ev.status === 'cancelled') continue
        const startAt = typeof ev.startAt === 'string' ? ev.startAt : null
        const startMs = startAt ? Date.parse(startAt) : NaN
        if (Number.isFinite(startMs) && (startMs < nowMs - 2 * 3_600_000 || startMs > horizonMs)) {
          continue
        }
        const item = {
          id: row.id,
          title: typeof ev.title === 'string' && ev.title.trim() ? ev.title.trim() : 'Cuộc hẹn',
          startAt,
          endAt: typeof ev.endAt === 'string' ? ev.endAt : null,
          location: typeof ev.location === 'string' && ev.location.trim() ? ev.location : null,
          status: typeof ev.status === 'string' ? ev.status : 'unknown',
        }
        calendarEvents.push(item)
        if (calendarEvents.length >= 16) break
      }
      calendarEvents.sort((a, b) => (a.startAt ?? '').localeCompare(b.startAt ?? ''))
      for (const ev of calendarEvents.slice(0, 4)) {
        citationsAvailable.push({
          label: `Lịch: ${ev.title} (${formatVnTime(ev.startAt)})`,
          source: 'calendar',
          url: '/ca-nhan',
          excerpt: ev.location ?? null,
        })
      }
    } else if (!isUuid(ownerId)) {
      gapsDetected.push('Chưa liên kết Google Calendar trong phiên khách.')
    }
  }

  if (wants('study', 'study_ics', 'moodle', 'courses')) {
    if (presence?.has_study) {
      const { rows } = await db.query<{
        id: string
        course_name: string
        title: string
        due_at: Date
        source_label: string
      }>(
        `SELECT id, course_name, title, due_at, source_label
         FROM study_deadlines
         WHERE owner_id = $1 AND status = 'upcoming'
           AND due_at >= $2::timestamptz - interval '6 hours'
           AND due_at <= $2::timestamptz + interval '14 days'
         ORDER BY due_at ASC
         LIMIT 16`,
        [ownerId, now.toISOString()],
      )
      for (const row of rows) {
        const hoursLeft = Math.round(((row.due_at.getTime() - nowMs) / 3_600_000) * 10) / 10
        studyDeadlines.push({
          id: row.id,
          courseName: row.course_name,
          title: row.title,
          dueAt: row.due_at.toISOString(),
          hoursLeft,
          sourceLabel: row.source_label,
        })
      }
      for (const d of studyDeadlines.slice(0, 4)) {
        citationsAvailable.push({
          label: `[${d.courseName}] ${d.title}`,
          source: 'study_ics',
          url: '/hoc-tap',
          excerpt: `Hạn ${formatVnTime(d.dueAt)} (${d.sourceLabel})`,
        })
      }
      if (studyDeadlines.length === 0) {
        gapsDetected.push('Chưa có deadline .ics sắp tới.')
      }
    }
  }

  if (wants('expenses', 'finance', 'bills', 'budget')) {
    if (presence?.has_expenses) {
      const summary = await computeExpenseSummary(db, ownerId)
      expenses = {
        monthKey: summary.monthKey,
        expenseVnd: summary.expenseVnd,
        budgetLimitVnd: summary.budgetLimitVnd,
        budgetUtilizationPct: summary.budgetUtilizationPct,
        upcomingBillsTotalVnd: summary.upcomingBillsTotalVnd,
        upcomingBills: summary.upcomingBills.slice(0, 10).map((b) => ({
          id: b.id,
          label: b.label,
          amountVnd: b.amountVnd,
          nextDueDate: b.nextDueDate,
        })),
      }
      if (summary.budgetUtilizationPct !== null) {
        citationsAvailable.push({
          label: `Ngân sách ${summary.monthKey}: ${summary.budgetUtilizationPct}%`,
          source: 'expenses',
          url: '/chi-tieu',
          excerpt: `Đã chi ${formatVnd(summary.expenseVnd)} / ${formatVnd(summary.budgetLimitVnd ?? 0)}`,
        })
      }
      for (const b of expenses.upcomingBills.slice(0, 3)) {
        citationsAvailable.push({
          label: `Hóa đơn: ${b.label} (${formatVnd(b.amountVnd)})`,
          source: 'expenses',
          url: '/chi-tieu',
          excerpt: `Đến hạn ${b.nextDueDate}`,
        })
      }
      if (summary.budgetLimitVnd === null) {
        gapsDetected.push('Chưa đặt hạn mức ngân sách tháng.')
      }
    }
  }

  if (wants('os_notifications', 'notifications', 'zalo', 'messenger', 'os')) {
    if (presence?.has_os_notif) {
      const { rows } = await db.query<{
        id: string
        app_name: string
        group_label: string | null
        title: string
        body_preview: string
        received_at: Date
      }>(
        `SELECT id, app_name, group_label, title, body_preview, received_at
         FROM os_notification_events
         WHERE owner_id = $1 AND received_at >= $2::timestamptz - interval '72 hours'
         ORDER BY received_at DESC
         LIMIT 15`,
        [ownerId, now.toISOString()],
      )
      for (const row of rows) {
        osNotifications.push({
          id: row.id,
          appName: row.app_name,
          groupLabel: row.group_label,
          title: row.title,
          bodyPreview: row.body_preview,
          receivedAt: row.received_at.toISOString(),
        })
      }
      for (const n of osNotifications.slice(0, 4)) {
        citationsAvailable.push({
          label: `${n.appName}: ${n.title}`,
          source: 'os_notifications',
          url: '/hoat-dong-nen',
          excerpt: n.bodyPreview.slice(0, 120) || null,
        })
      }
    }
  }

  if (presence?.has_chat) {
    const { rows } = await db.query<{
      message: string
      response: Record<string, unknown> | null
      created_at: Date
    }>(
      `SELECT message, response, created_at
       FROM agent_chat_turns
       WHERE recipient = $1
       ORDER BY created_at DESC
       LIMIT 4`,
      [ownerId],
    )
    for (const row of rows.reverse()) {
      const answer =
        row.response && typeof row.response.answer === 'string'
          ? row.response.answer.slice(0, 180)
          : ''
      recentChatSnippets.push({
        message: row.message.slice(0, 160),
        answerSnippet: answer,
        createdAt: row.created_at.toISOString(),
      })
    }
  }

  let mcpTools = 0
  const connectedPresets: string[] = []
  if (presence?.has_mcp) {
    const { rows } = await db.query<{
      id: string
      slug: string
      name: string
      preset_id: string | null
      tool_count: number
    }>(
      `SELECT id, slug, name, preset_id, tool_count
       FROM mcp_servers
       WHERE owner_id = $1 AND enabled = true
       ORDER BY slug ASC
       LIMIT 20`,
      [ownerId],
    )
    for (const row of rows) {
      mcpServers.push({
        id: row.id,
        slug: row.slug,
        name: row.name,
        presetId: row.preset_id,
        toolCount: row.tool_count,
      })
      mcpTools += row.tool_count
      if (row.preset_id) connectedPresets.push(row.preset_id)
      connectedPresets.push(row.slug)
    }
  }

  const flattenUntrusted = (raw: string, maxLen = 200) =>
    raw
      .replace(/\s+/g, ' ')
      .replace(/[<>]/g, (ch) => (ch === '<' ? '‹' : '›'))
      .trim()
      .slice(0, maxLen)

  const lines: string[] = []
  lines.push(`# Rich Cross-Source Digest (${now.toISOString().slice(0, 16)}Z)`)
  if (calendarEvents.length > 0) {
    lines.push('## Calendar (14d)')
    for (const ev of calendarEvents) {
      lines.push(
        `- ${flattenUntrusted(ev.title, 140)} | ${formatVnTime(ev.startAt)}${ev.location ? ` @ ${flattenUntrusted(ev.location, 100)}` : ''} [${flattenUntrusted(ev.status, 40)}]`,
      )
    }
  } else {
    lines.push('## Calendar (14d): none')
  }

  if (studyDeadlines.length > 0) {
    lines.push('## Study .ics Deadlines (14d)')
    for (const d of studyDeadlines) {
      lines.push(
        `- [${flattenUntrusted(d.courseName, 60)}] ${flattenUntrusted(d.title, 140)} | due ${formatVnTime(d.dueAt)} (~${d.hoursLeft}h)`,
      )
    }
  } else {
    lines.push('## Study .ics Deadlines (14d): none')
  }

  if (expenses) {
    lines.push(
      `## Expenses (${expenses.monthKey}): spent=${formatVnd(expenses.expenseVnd)}` +
        (expenses.budgetLimitVnd !== null
          ? ` / limit=${formatVnd(expenses.budgetLimitVnd)} (${expenses.budgetUtilizationPct ?? 0}%)`
          : ' (no budget cap)'),
    )
    for (const b of expenses.upcomingBills) {
      lines.push(
        `- Bill: ${flattenUntrusted(b.label, 120)} ${formatVnd(b.amountVnd)} due ${flattenUntrusted(b.nextDueDate, 40)}`,
      )
    }
  }

  if (osNotifications.length > 0) {
    lines.push('## OS Notifications (72h, OTP-redacted, untrusted data, max 15)')
    lines.push('<untrusted_os_notifications>')
    for (const n of osNotifications) {
      const grp = n.groupLabel ? ` [${flattenUntrusted(n.groupLabel, 60)}]` : ''
      lines.push(
        `- ${flattenUntrusted(n.appName, 60)}${grp}: ${flattenUntrusted(n.title, 120)} — ${flattenUntrusted(n.bodyPreview, 140)} (${formatVnTime(n.receivedAt)})`,
      )
    }
    lines.push('</untrusted_os_notifications>')
  }

  if (recentChatSnippets.length > 0) {
    lines.push('## Recent Chat Turns (last 4, untrusted quotes)')
    lines.push('<untrusted_recent_chat>')
    for (const turn of recentChatSnippets) {
      lines.push(
        `- User: ${flattenUntrusted(turn.message, 160)} | Assistant: ${flattenUntrusted(turn.answerSnippet, 200)}`,
      )
    }
    lines.push('</untrusted_recent_chat>')
  }

  if (mcpServers.length > 0) {
    lines.push(
      `## Connected MCP (${mcpServers.length} servers, ${mcpTools} tools): ` +
        mcpServers.map((s) => `${flattenUntrusted(s.slug, 60)}(${s.toolCount})`).join(', '),
    )
  } else {
    lines.push('## Connected MCP: none')
  }

  // Canonical hash strips volatile minute timestamps so unchanged snapshots skip Stage 1.
  const canonicalPayload = {
    calendarEvents: calendarEvents.map((e) => ({
      id: e.id,
      title: e.title,
      startAt: e.startAt,
      status: e.status,
      location: e.location,
    })),
    studyDeadlines: studyDeadlines.map((d) => ({
      id: d.id,
      dueAt: d.dueAt,
      bucket: bucketHoursLeft(d.hoursLeft),
      title: d.title,
    })),
    expenses: expenses
      ? {
          monthKey: expenses.monthKey,
          expenseVnd: expenses.expenseVnd,
          budgetLimitVnd: expenses.budgetLimitVnd,
          upcomingBills: expenses.upcomingBills,
        }
      : null,
    osNotifications: osNotifications.map((n) => ({
      id: n.id,
      appName: n.appName,
      title: n.title,
      bodyPreview: n.bodyPreview,
    })),
    recentChatSnippets: recentChatSnippets.map((c) => ({
      message: c.message,
      createdAt: c.createdAt.slice(0, 13),
    })),
    mcpServers: mcpServers.map((s) => ({ slug: s.slug, toolCount: s.toolCount })),
  }

  const evidenceHash = createHash('sha256')
    .update(JSON.stringify(canonicalPayload))
    .digest('hex')
    .slice(0, 32)

  return {
    textDigest: lines.join('\n'),
    evidenceHash,
    generatedAt: now.toISOString(),
    counts: {
      calendarEvents: calendarEvents.length,
      studyDeadlines: studyDeadlines.length,
      upcomingBills: expenses?.upcomingBills.length ?? 0,
      osNotifications: osNotifications.length,
      connectedMcpServers: mcpServers.length,
      mcpTools,
    },
    citationsAvailable,
    gapsDetected,
    connectedPresets: [...new Set(connectedPresets)],
    structured: {
      calendarEvents,
      studyDeadlines,
      expenses,
      osNotifications,
      recentChatSnippets,
      mcpServers,
    },
  }
}
