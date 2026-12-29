const videoHosts = [
  'meet.google.com',
  'zoom.us',
  'teams.microsoft.com',
  'teams.live.com',
  'webex.com',
]
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function httpsLink(value) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    return url.href
  } catch {
    return null
  }
}

export function videoMeetingLink(value) {
  const link = httpsLink(value)
  if (!link) return null
  const { hostname } = new URL(link)
  return videoHosts.some((host) => hostname === host || hostname.endsWith(`.${host}`)) ? link : null
}

export function meetingPreparation({ hangoutLink, conferenceData, description, location }) {
  const sourceNotes = typeof description === 'string' ? description.slice(0, 4000) : ''
  const notes = sourceNotes
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>|<\/(?:p|div|li)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&([a-z]+|#(?:x[0-9a-f]+|\d+));/gi, (entity, value) => {
      if (!value.startsWith('#')) return Object.hasOwn(entities, value) ? entities[value] : entity
      const code =
        value.startsWith('#x') || value.startsWith('#X')
          ? Number.parseInt(value.slice(2), 16)
          : Number(value.slice(1))
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : entity
    })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 620)

  const videoEntries = Array.isArray(conferenceData?.entryPoints) ? conferenceData.entryPoints : []
  const conferenceLink = videoEntries.find(
    (entry) => entry?.entryPointType === 'video' && httpsLink(entry.uri),
  )?.uri
  const mentionedLinks = sourceNotes.match(/https:\/\/[^\s<>"']+/gi) ?? []
  const joinUrl =
    httpsLink(hangoutLink) ??
    httpsLink(conferenceLink) ??
    videoMeetingLink(location) ??
    mentionedLinks
      .map((link) => videoMeetingLink(link.replace(/&amp;/g, '&').replace(/[.,;)]+$/, '')))
      .find(Boolean) ??
    null
  return notes || joinUrl ? { notes, joinUrl } : null
}
