export function normalizeVoiceText(text: string) {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replaceAll('đ', 'd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export type VoiceIntent =
  | 'stop'
  | 'attendance'
  | 'different-transport'
  | 'self-travel'
  | 'ride-declined'
  | 'acknowledge-declined'
  | 'delegate'
  | 'ride'
  | 'acknowledge'
  | 'affirm'
  | 'question'
  | 'unclear'

const politeLead =
  '(?:(?:da|vang|u|um|uhm|ua|a|co|ok|oke|okay|okie|okela|duoc|duoc roi|dung roi|chac chan)\\s+)*'
const politeTail =
  '(?:\\s+(?:nha|nhe|di|a|em|ban|oi|luon|ngay|roi|giup minh|giup toi|ho minh|ho toi|cho minh|cho toi|nhe ban|nha ban))*'
const affirmCoreRe = new RegExp(
  `^${politeLead}(?:(?:minh|toi|em)\\s+)?(?:ok|oke|okay|okie|okela|da|vang|u|ua|co|duoc|duoc roi|dong y|xac nhan|chot|chot vay|dung roi|dung xac nhan|chac chan)${politeTail}$`,
)
const affirmRideRe = new RegExp(
  `^${politeLead}(?:(?:minh|toi|em)\\s+)?(?:ok|oke|okay|okie|okela|da|vang|u|ua|co|duoc|duoc roi|dong y|xac nhan|chot|dung roi|dung)\\s+(?:chot\\s+)?(?:phuong an\\s+|dat\\s+|goi\\s+|book\\s+)?(?:chuyen\\s+)?xe${politeTail}$`,
)
const affirmActionRe = new RegExp(
  `^${politeLead}(?:(?:minh|toi|em)\\s+)?(?:ok|oke|okay|okie|okela|u|ua|co|duoc|duoc roi|da|vang|dong y|xac nhan|chot|dung roi)\\s+(?:dat|goi)(?:\\s+(?:di|luon|ngay|nha|nhe|a|giup minh|giup toi|ho minh|ho toi|cho minh|cho toi))*$`,
)
const affirmAckLeadStart =
  '(?:ok|oke|okay|okie|okela|da|vang|u|ua|co|duoc|duoc roi|dong y|dung roi|dung|chac chan)'
const affirmAckLeadAfterPronoun =
  '(?:ok|oke|okay|okie|okela|vang|duoc|duoc roi|dong y|dung roi|chac chan)'
const affirmAckTarget =
  '(?:xac nhan(?:\\s+(?:(?:se|van|co(?:\\s+the)?)\\s+)?(?:tham du|tham gia|da ro|lich hen|cuoc hen))?|ghi nhan(?:\\s+(?:(?:se|van|co(?:\\s+the)?)\\s+)?(?:da ro|tham du|tham gia|nhac hen))?|chot(?:\\s+(?:(?:se|van|co(?:\\s+the)?)\\s+)?(?:tham du|tham gia|lich hen|cuoc hen))?|tham du|tham gia|da ro|ro roi)'
const affirmAckTail =
  '(?:\\s+(?:dung gio|cuoc hen|lich hen|buoi hop|nay|nhe|nha|di|roi|giup minh|giup toi|ho minh|ho toi|cho minh|cho toi))*'
const affirmAcknowledgeRe = new RegExp(
  `^${politeLead}(?:${affirmAckLeadStart}\\s+(?:(?:la|minh|toi|em)\\s+)?|(?:minh|toi|em)\\s+${affirmAckLeadAfterPronoun}\\s+)(?:se\\s+|van\\s+|co\\s+)?${affirmAckTarget}${affirmAckTail}${politeTail}$`,
)
const rideCueRe =
  /\b(dat xe|goi xe|book xe|dat chuyen xe|chot dat xe|chot chuyen xe|dat giup (?:minh |toi |em )?(?:chuyen )?xe|goi giup (?:minh |toi |em )?(?:chuyen )?xe|dat ho (?:minh |toi |em )?(?:chuyen )?xe|chon (?:phuong an )?xe)\b/
const directRideConfirmRe =
  /^(?:dat|goi|book)\s+(?:chuyen\s+)?xe\s+(?:di|luon|ngay)(?:\s+(?:nha|nhe|a|giup minh|giup toi|ho minh|ho toi|cho minh|cho toi))*$/
const acknowledgeCueRe =
  /\b(da ro|ro roi|nam duoc|hieu roi|biet roi|tham du|tham gia|ghi nhan|xac nhan(?:\s+(?:se|van|co(?:\s+the)?))?\s+(?:tham du|tham gia|da ro|cuoc hen|lich hen)|chot tham du|danh dau da ro)\b/
const acknowledgePhraseRe =
  /\b(da ro|ro roi|nam duoc(?: thong tin)?|hieu roi|biet roi|(?:xac nhan|ghi nhan|chot)\s+(?:(?:se|van|co(?:\s+the)?)\s+)?(?:tham du|tham gia|da ro|cuoc hen|lich hen)|danh dau da ro|(?:minh|toi|em)\s+(?:se|van|co(?:\s+the)?)\s+(?:tham du|tham gia)|(?:minh|toi|em)\s+(?:tham du|tham gia))\b/

function isNegatedOrDelayText(text: string, rawLower: string) {
  return (
    /\b(khong|chang|chua|thoi|nhung|khoan|nghi them|doi lich|doi gio|huy)\b/.test(text) ||
    /\b(?:đừng|bận)\b/u.test(rawLower) ||
    /\bdang ban\b/.test(text)
  )
}

export function hasRideCue(text: string) {
  const plain = normalizeVoiceText(text)
  const rawLower = text.toLowerCase()
  return !isNegatedOrDelayText(plain, rawLower) && rideCueRe.test(plain)
}

export function isDirectRideConfirmReply(text: string) {
  const plain = normalizeVoiceText(text)
  const rawLower = text.toLowerCase()
  return Boolean(
    plain &&
    !text.includes('?') &&
    !isNegatedOrDelayText(plain, rawLower) &&
    directRideConfirmRe.test(plain),
  )
}

export function hasAcknowledgeCue(text: string) {
  return acknowledgeCueRe.test(normalizeVoiceText(text))
}

export function voiceInputIntent(text: string): VoiceIntent {
  const plain = normalizeVoiceText(text)
  const rawLower = text.toLowerCase()
  if (
    /\b(dung lai|dung lam gi|dung quyet|dung chon|dung tu quyet|khong duoc quyet|ket thuc cuoc goi|stop|hang up)\b/.test(
      plain,
    )
  )
    return 'stop'
  if (
    /(?:^|\b(?:toi|minh|em) )(?:se |chon )?(?:di bo|tu lai|tu di|di (?:bang )?(?:xe buyt|tau dien|metro|xe may|xe dap))\b/.test(
      plain,
    ) &&
    !text.includes('?') &&
    !/\b(neu|lieu|duoc khong|kip khong|bao lau|hay)\b/.test(plain)
  )
    return 'self-travel'
  if (
    /\b(?:(?:khong|chang|chua|khoan) (?:muon |can |nen |dong y )?|dung )(?:xac nhan\s+)?(?:dat xe|goi xe|book xe)\b|^(?:(?:toi|minh|em) )?chua dong y(?: dau)?$/.test(
      plain,
    )
  )
    return 'ride-declined'
  if (
    /\b(?:(?:khong|chang|chua|khoan) (?:muon |can |nen |dong y )?|dung )(?:xac nhan|ghi nhan|chot)(?:\s+(?:(?:se|van|co(?:\s+the)?)\s+)?(?:tham du|tham gia|da ro|lich hen|cuoc hen))?\b/.test(
      plain,
    )
  )
    return 'acknowledge-declined'
  if (
    /\b(di bo|tu di|tu lai|xe buyt|tau dien|metro|xe may|xe dap)\b.*\b(duoc khong|kip (?:gio|khong)|bao lau|may gio)\b/.test(
      plain,
    )
  )
    return 'question'
  if (
    /\b(khong|chang|chua|dung) (?:muon |thich |can |nen )?(?:(?:di bang |di )?xe|dat xe|goi xe|di bo|tu di|di grab|di taxi)\b/.test(
      plain,
    )
  )
    return 'different-transport'
  if (
    /\b(khong|chang|chua) (?:(?:muon|dinh|the|tien|chac|se|co)\s+){0,2}(?:di(?! (?:som|muon|tre|gap)\b)|tham du|tham gia|den duoc|den (?:cuoc hen|buoi hop))\b|\b(bo buoi (?:hop|hen)|thoi (?:di|khoi di)|(?:toi |minh )?xin vang|vang mat)\b/.test(
      plain,
    )
  )
    return 'attendance'
  if (
    /\b(tu quyet|tuy ban|ban chon giup|ban chon di|chon giup|khong muon chon|khong thich chon|khong biet chon|you decide|up to you)\b/.test(
      plain,
    ) ||
    /^(toi |minh |em )?khong biet$|^i (don t|dont|do not) know$/.test(plain)
  )
    return 'delegate'
  if (
    /\b(tai sao|bao lau|bao nhieu|luc may gio|khi nao|co nghia la gi|nhac lai|noi lai|why|how long|when|como|duoc khong|ha ban|phai khong|ton phi|o dau|link nao|phong nao|ai chu tri|chuan bi gi|co can)\b/.test(
      plain,
    ) ||
    /^(neu|lieu|tai sao|co the)\b/.test(plain) ||
    /\?\s*$/.test(text)
  )
    return 'question'
  const negated = isNegatedOrDelayText(plain, rawLower)
  const startsWithAlready = /^\s*đã\b/u.test(rawLower)
  if (
    !negated &&
    (affirmCoreRe.test(plain) ||
      affirmRideRe.test(plain) ||
      affirmActionRe.test(plain) ||
      (!startsWithAlready && affirmAcknowledgeRe.test(plain)))
  )
    return 'affirm'
  if (
    !negated &&
    /\b(dat xe|goi xe|book xe|dat chuyen xe|dat giup (?:minh |toi |em )?(?:chuyen )?xe|goi giup (?:minh |toi |em )?(?:chuyen )?xe|dat ho (?:minh |toi |em )?(?:chuyen )?xe|chon (?:phuong an )?xe)\b/.test(
      plain,
    )
  ) {
    return 'ride'
  }
  if (!negated && acknowledgePhraseRe.test(plain)) return 'acknowledge'
  return 'unclear'
}

export function voiceClarification(intent: VoiceIntent, options?: { online?: boolean }) {
  if (intent === 'attendance') {
    return options?.online
      ? 'Bạn muốn bỏ cuộc hẹn này, hay vẫn tham dự?'
      : 'Bạn muốn bỏ cuộc hẹn này, hay vẫn tham dự nhưng muốn đổi cách đi?'
  }
  if (intent === 'different-transport') {
    return options?.online
      ? 'Bạn vẫn muốn tham dự cuộc hẹn này chứ?'
      : 'Bạn vẫn muốn tham dự chứ? Nếu có, bạn muốn tự đi hay cần mình gợi ý cách khác?'
  }
  if (intent === 'ride-declined') {
    return options?.online
      ? 'Được, mình sẽ dừng ở đây. Khi nào muốn xác nhận lại, bạn cứ nói nhé.'
      : 'Được, mình sẽ dừng ở đây. Khi nào muốn xem lại phương án đặt xe, bạn cứ nói nhé.'
  }
  if (intent === 'acknowledge-declined')
    return 'Được, mình sẽ dừng ở đây. Khi nào muốn xác nhận lại, bạn cứ nói nhé.'
}

const nonBookingWholeRe =
  /\b(nghe gia|xem gia|bao gia|tinh gia|gia cuoc|bao nhieu tien|xem tuyen|chon diem|doi diem don|xem diem don|kiem tra diem don|xac nhan diem don|cap nhat diem don|muon nghe|muon xem|muon biet|tham khao)\b/
const nonBookingClauseRe =
  /\b(nghe gia|xem gia|bao gia|tinh gia|gia cuoc|bao nhieu tien|xem tuyen|chon diem|doi diem don|xem diem don|kiem tra diem don|xac nhan diem don|cap nhat diem don|muon nghe|muon xem|muon biet|tham khao)\b/
const bookingTargetRe =
  /\b(dat xe|goi xe|book xe|dat chuyen xe|dat chuyen xe nay|chuyen xe nay|chot dat xe|chot chuyen xe|xac nhan dat xe|dong y dat xe|xac nhan chuyen xe|dong y chuyen xe|muon (?:minh |toi |em )?(?:dat|goi|chot)(?: chuyen)? xe)\b/
const bookingConfirmationCueRe = /\b(xac nhan|dong y|chot|muon (?:minh |toi )?(?:dat|goi|chot))\b/

export function isRideBookingConfirmationPrompt(agentQuestion: string): boolean {
  const full = normalizeVoiceText(agentQuestion)
  if (!full || nonBookingWholeRe.test(full)) return false
  const clauses = agentQuestion
    .split(/[.!\n]+/)
    .map((clause) => clause.trim())
    .filter(Boolean)
  const focusClause =
    clauses.filter((clause) => clause.includes('?')).at(-1) ?? clauses.at(-1) ?? agentQuestion
  const question = normalizeVoiceText(focusClause)
  if (!question || nonBookingClauseRe.test(question)) return false
  return bookingTargetRe.test(question) && bookingConfirmationCueRe.test(question)
}

export function isRideConfirmation(
  turn: VoiceIntent,
  previousUser: VoiceIntent | undefined,
  agentQuestion: string,
  rawInput = '',
) {
  if (previousUser !== 'ride' || !isRideBookingConfirmationPrompt(agentQuestion)) return false
  return turn === 'affirm' || (turn === 'ride' && isDirectRideConfirmReply(rawInput))
}

const nonAckWholeRe =
  /\b(nghe them|xem them|doc ghi chu|xem ghi chu|xem link|mo link|nghe chi tiet|xem chi tiet|xem lich|doi gio|huy lich|doi lich|truoc khi|truoc khong|muon nghe|muon xem|muon biet|tham khao|con muon|co muon doi)\b/
const nonAckClauseRe =
  /\b(nghe them|xem them|ghi chu|link hop|chi tiet|doi gio|huy lich|doi lich|truoc khi|truoc khong|muon nghe|muon xem|muon biet|tham khao|con muon|hay)\b/
const ackTargetRe =
  /\b(tham du|tham gia|da ro|da nam|nam thong tin|thong tin cuoc hen|cuoc hen nay|buoi hop nay|nhac hen|lich hen)\b/
const ackConfirmationCueRe = /\b(xac nhan|dong y|chot|ghi nhan)\b/

export function isAcknowledgeConfirmationPrompt(agentQuestion: string): boolean {
  const full = normalizeVoiceText(agentQuestion)
  if (!full || nonAckWholeRe.test(full)) return false
  const clauses = agentQuestion
    .split(/[.!\n]+/)
    .map((clause) => clause.trim())
    .filter(Boolean)
  const focusClause =
    clauses.filter((clause) => clause.includes('?')).at(-1) ?? clauses.at(-1) ?? agentQuestion
  const question = normalizeVoiceText(focusClause)
  if (!question || nonAckClauseRe.test(question)) return false
  return ackTargetRe.test(question) && ackConfirmationCueRe.test(question)
}

export function isAcknowledgeConfirmation(
  turn: VoiceIntent,
  previousUser: VoiceIntent | undefined,
  agentQuestion: string,
) {
  return (
    turn === 'affirm' &&
    previousUser === 'acknowledge' &&
    isAcknowledgeConfirmationPrompt(agentQuestion)
  )
}
