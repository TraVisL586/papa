export type ParsedIcsDeadline = {
  uid: string
  courseName: string
  title: string
  description: string | null
  startsAt: string | null
  dueAt: string
}

function unfoldIcsLines(raw: string): string[] {
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const rawLines = normalized.split('\n')
  const unfolded: string[] = []
  for (const line of rawLines) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && unfolded.length > 0) {
      unfolded[unfolded.length - 1] += line.slice(1)
    } else if (line.trim()) {
      unfolded.push(line)
    }
  }
  return unfolded
}

function unescapeIcsText(value: string): string {
  return value
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim()
}

function parseIcsDate(rawValue: string, params: string): string | null {
  const value = rawValue.trim()
  // YYYYMMDDTHHMMSSZ (UTC)
  let m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value)
  if (m) {
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`
    return Number.isFinite(Date.parse(iso)) ? iso : null
  }
  // YYYYMMDDTHHMMSS (floating or TZID)
  m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(value)
  if (m) {
    const tzidMatch = /TZID=([^;:]+)/i.exec(params)
    const tz = tzidMatch?.[1]?.trim() ?? 'Asia/Ho_Chi_Minh'
    const offset =
      tz === 'UTC' || tz === 'Etc/UTC'
        ? 'Z'
        : tz === 'Asia/Ho_Chi_Minh' || tz === 'Asia/Saigon' || tz === 'Asia/Bangkok'
          ? '+07:00'
          : '+07:00'
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${offset}`
    const parsed = Date.parse(iso)
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
  }
  // YYYYMMDD (date-only -> end of day in Asia/Ho_Chi_Minh for deadlines)
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(value)
  if (m) {
    const iso = `${m[1]}-${m[2]}-${m[3]}T23:59:00+07:00`
    const parsed = Date.parse(iso)
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
  }
  return null
}

function extractCourseName(summary: string, categories: string | null): string {
  if (categories && categories.trim()) {
    const cleaned = categories.split(',')[0].trim()
    if (cleaned) return cleaned.slice(0, 80)
  }
  const colonIdx = summary.indexOf(':')
  if (colonIdx > 1 && colonIdx <= 40) return summary.slice(0, colonIdx).trim()
  const dashMatch = /^([A-Z]{2,6}\d{2,4}(?:\.[A-Z0-9]+)?)\s*[-–|]/.exec(summary)
  if (dashMatch) return dashMatch[1].trim()
  return 'General'
}

/**
 * Pure RFC 5545 .ics parser tailored for Moodle / courses.uit.edu.vn calendar exports.
 */
export function parseIcsDeadlines(rawIcs: string): ParsedIcsDeadline[] {
  const lines = unfoldIcsLines(rawIcs)
  const results: ParsedIcsDeadline[] = []

  let current: {
    uid?: string
    summary?: string
    description?: string
    categories?: string
    dtStart?: string | null
    dtEnd?: string | null
  } | null = null

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = {}
      continue
    }
    if (line === 'END:VEVENT') {
      if (current) {
        const dueAt = current.dtEnd ?? current.dtStart
        const title = current.summary?.trim()
        if (dueAt && title) {
          const uid = current.uid?.trim() || `${title}:${dueAt}`
          results.push({
            uid: uid.slice(0, 240),
            courseName: extractCourseName(title, current.categories ?? null),
            title: title.slice(0, 240),
            description: current.description?.trim()
              ? current.description.trim().slice(0, 1200)
              : null,
            startsAt: current.dtStart ?? null,
            dueAt,
          })
        }
      }
      current = null
      continue
    }
    if (!current) continue

    const colonPos = line.indexOf(':')
    if (colonPos <= 0) continue
    const left = line.slice(0, colonPos)
    const value = line.slice(colonPos + 1)
    const semiPos = left.indexOf(';')
    const key = (semiPos >= 0 ? left.slice(0, semiPos) : left).toUpperCase()
    const params = semiPos >= 0 ? left.slice(semiPos + 1) : ''

    if (key === 'UID') current.uid = value.trim()
    else if (key === 'SUMMARY') current.summary = unescapeIcsText(value)
    else if (key === 'DESCRIPTION') current.description = unescapeIcsText(value)
    else if (key === 'CATEGORIES') current.categories = unescapeIcsText(value)
    else if (key === 'DTSTART') current.dtStart = parseIcsDate(value, params)
    else if (key === 'DTEND') current.dtEnd = parseIcsDate(value, params)
  }

  return results
}
