type SupportedKind = 'personal' | 'shopping' | 'finance' | 'workshop'
type ChatRoute = { kind: SupportedKind } | { kind: 'unsupported'; answer: string }

const unavailable =
  'PAPA hiện hỗ trợ cuộc hẹn, chuẩn bị giỏ Abby và xem ví thử. Mình chưa hỗ trợ yêu cầu này.'

const unsupportedActions: Array<{ pattern: RegExp; unless?: RegExp; answer: string }> = [
  {
    pattern: /\b(dat|mua|doi|huy|tim) (ve may bay|chuyen bay|khach san)\b/,
    answer:
      'Mình chưa hỗ trợ đặt vé máy bay hay khách sạn. Bạn có thể tra ngày, điểm đến và điều kiện đổi hủy trực tiếp trên hãng hoặc nền tảng đặt chỗ.',
  },
  {
    pattern: /\b(dat|goi) ((?:ho |giup )?(?:toi |minh )?)?(grab|uber|be bike|xe that)\b/,
    unless:
      /\b(?:khong|chang|chua|dung|khoi)\s+(?:muon\s+|can\s+|nen\s+)?(?:(?:dat|goi)\s+(?:xe\s+)?(?:hay\s+|hoac\s+)?)?(?:dat|goi)\s+(?:(?:ho|giup)\s+)?(?:(?:toi|minh)\s+)?(?:grab|uber|be bike|xe that)\b/,
    answer:
      'Mình chưa hỗ trợ đặt hoặc gọi xe. Bạn có thể mở ứng dụng gọi xe để kiểm tra điểm đón, điểm đến và giá chuyến thật.',
  },
  {
    pattern:
      /\b(viet|tao|chay|sua|cai dat|trien khai)\b.*\b(python|javascript|typescript|node ?js|thuat toan|dijkstra|code|chuong trinh|ma nguon|script)\b|\b(thuat toan|dijkstra)\b.*\b(python|javascript|typescript|node ?js|code)\b/,
    answer:
      'Mình chưa hỗ trợ viết hoặc chạy mã trong PAPA. Bạn có thể mở công cụ lập trình và đưa ví dụ đầu vào, kết quả mong muốn để kiểm tra.',
  },
]

const normalize = (message: string) =>
  message
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replaceAll('đ', 'd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

export function asksWorkshopRegistration(message: string) {
  return /\b(trang thai|ho so dang ky|da dang ky|dang ky cua|dang ky.*chua|don dang ky|ve cua|ma dang ky)\b/.test(
    normalize(message),
  )
}

const sendDirectTriggers = [
  'nhan tin cho',
  'gui tin cho',
  'gui tin nhan cho',
  'gui loi nhan cho',
  'gui email cho',
  'gui mail cho',
]
const draftVerbWords = new Set(['soan', 'viet', 'nhap', 'mau'])
const absenceSignalPhrases = [
  'se nghi',
  'xin nghi',
  'xin vang',
  'se vang',
  'vang mat',
  'nghi hom nay',
  'khong den duoc',
  'khong tham du',
  'khong tham gia',
]
const delaySignalWords = new Set(['tre', 'muon'])

function extractDelayMinutes(words: string[]) {
  for (let i = 1; i < words.length; i++) {
    if (words[i] !== 'phut') continue
    const token = words[i - 1]
    if (!token || token.length > 3) continue
    let allDigits = true
    for (let j = 0; j < token.length; j++) {
      const code = token.charCodeAt(j)
      if (code < 48 || code > 57) {
        allDigits = false
        break
      }
    }
    if (!allDigits) continue
    const minutes = Number(token)
    if (minutes >= 1 && minutes <= 300) return token
  }
  return undefined
}

const directSendNegationPrefix =
  /\b(?:khong|chang|chua|dung|khoi)\s+(?:(?:muon|can|nen|phai|dinh|can thiet)\s+)?(?:(?:ban|papa|minh|toi|em|tu|se)\s+)?(?:(?:(?:nhan|gui|bao|dat|goi|mua|viet|chay)(?:\s+[a-z0-9]+){0,3}\s+(?:hay|hoac)\s+))?$/

function isNegatedAt(text: string, index: number) {
  const prefix = text.slice(Math.max(0, index - 64), index)
  return directSendNegationPrefix.test(prefix)
}

function hasUnnegatedSubstring(tokens: string, trigger: string) {
  let from = 0
  while (from <= tokens.length - trigger.length) {
    const idx = tokens.indexOf(trigger, from)
    if (idx < 0) return false
    const leftOk = idx === 0 || tokens[idx - 1] === ' '
    const endIdx = idx + trigger.length
    const rightOk = endIdx === tokens.length || tokens[endIdx] === ' '
    if (leftOk && rightOk && !isNegatedAt(tokens, idx)) return true
    from = idx + 1
  }
  return false
}

function hasUnnegatedRegexMatch(text: string, pattern: RegExp) {
  const globalPattern = new RegExp(
    pattern.source,
    pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g',
  )
  for (const match of text.matchAll(globalPattern)) {
    if (match.index !== undefined && !isNegatedAt(text, match.index)) return true
  }
  return false
}

function matchDirectSendBoundary(message: string) {
  const tokens = plainTokens(message)
  if (!tokens) return undefined
  const words = tokens.split(' ')
  if (words.some((word) => draftVerbWords.has(word))) return undefined
  if (tokens.includes('la gi') || tokens.includes('cach ')) return undefined
  if (!sendDirectTriggers.some((trigger) => hasUnnegatedSubstring(tokens, trigger)))
    return undefined
  const limitation = 'Mình chưa gửi được tin nhắn hay email.'
  if (absenceSignalPhrases.some((phrase) => tokens.includes(phrase))) {
    return `${limitation} Bạn có thể tự gửi lời nhắn này. “Chào mọi người, mình xin báo vắng buổi họp. Cảm ơn mọi người đã thông cảm.”`
  }
  if (words.some((word) => delaySignalWords.has(word))) {
    const delay = extractDelayMinutes(words)
    return `${limitation} Bạn có thể tự gửi lời nhắn này. “Mình có thể đến muộn${delay ? ' khoảng ' + delay + ' phút' : ''}. Mình sẽ cập nhật giờ đến sớm nhất có thể.”`
  }
  return `${limitation} Bạn muốn nhắn nội dung gì? Mình có thể soạn để bạn tự gửi.`
}

const directSendPattern =
  /\b(gui|nhan|nhan tin|bao) (?:(?:ho|giup) (?:toi |minh )?)?(?:tin nhan|email|mail|cho (?:moi nguoi|nhom|nguoi tham gia|nguoi du hop|sep|dong nghiep|khach hang|doi tac|team))\b/

export function targetedUnsupportedAnswer(message: string) {
  const text = normalize(message)
  if (
    /\b(soan|viet) (?:giup (?:minh |toi )?)?(?:mot )?(?:loi|tin|tin nhan|email|thu|nhap)\b/.test(
      text,
    )
  )
    return undefined
  if (hasUnnegatedRegexMatch(text, directSendPattern)) {
    const limitation = 'Mình chưa gửi được tin nhắn hay email.'
    if (
      /\b(se nghi|xin nghi|xin vang|se vang|vang mat|khong (?:the )?(?:tham du|tham gia|den duoc))\b/.test(
        text,
      )
    ) {
      return `${limitation} Bạn có thể tự gửi lời nhắn này. “Chào mọi người, mình xin báo vắng buổi họp. Cảm ơn mọi người đã thông cảm.”`
    }
    if (/\b(?:se |sap |den |toi |bi )(?:tre|muon)\b/.test(text)) {
      const delay = /\b(?:tre|muon)\s+(?:khoang\s+)?(\d{1,3})\s*phut\b/.exec(text)?.[1]
      return `${limitation} Bạn có thể tự gửi lời nhắn này. “Mình có thể đến muộn${delay ? ' khoảng ' + delay + ' phút' : ''}. Mình sẽ cập nhật giờ đến sớm nhất có thể.”`
    }
    return `${limitation} Bạn muốn nhắn nội dung gì? Mình có thể soạn để bạn tự gửi.`
  }
  return (
    matchDirectSendBoundary(message) ??
    unsupportedActions.find(
      ({ pattern, unless }) => hasUnnegatedRegexMatch(text, pattern) && !unless?.test(text),
    )?.answer
  )
}

export function appointmentSelfTravel(message: string) {
  const text = normalize(message)
  if (message.includes('?') || /\b(neu|lieu|duoc khong|kip khong|bao lau|hay)\b/.test(text))
    return undefined
  const choice =
    /(?:^|\b(?:toi|minh|em) )(?:se |chon )?(di bo|tu lai(?: xe)?|tu di|di (?:bang )?(?:xe buyt|tau dien|metro|xe may|xe dap))\b/.exec(
      text,
    )?.[1]
  if (!choice) return undefined
  const transport = {
    'di bo': 'đi bộ',
    'tu lai': 'tự lái',
    'tu lai xe': 'tự lái xe',
    'tu di': 'tự đi',
    'xe buyt': 'đi xe buýt',
    'tau dien': 'đi tàu điện',
    metro: 'đi metro',
    'xe may': 'đi xe máy',
    'xe dap': 'đi xe đạp',
  }
  const mode = choice === 'di bo' ? choice : choice.replace(/^di (?:bang )?/, '')
  return transport[mode as keyof typeof transport]
}

const rideBookPhrases = ['dat xe', 'goi xe', 'book xe']
const rideStatusSkipPhrases = [
  'da dat',
  'cua toi',
  'het bao nhieu',
  'ton phi',
  'gia cuoc',
  'the nao',
  'ra sao',
]

/** Detect explicit simulated ride booking requests (including named destinations) without regex. */
export function asksRideBooking(message: string) {
  if (message.includes('?') || declinesRideReview(message)) return false
  const tokens = plainTokens(message)
  if (!tokens || rideStatusSkipPhrases.some((phrase) => tokens.includes(phrase))) return false
  return rideBookPhrases.some(
    (phrase) =>
      tokens === phrase ||
      tokens.startsWith(phrase + ' ') ||
      tokens.includes(' ' + phrase + ' ') ||
      tokens.endsWith(' ' + phrase),
  )
}

export function declinesRideReview(message: string) {
  const text = normalize(message)
  return /\b(?:(?:khong|chang|chua) (?:muon |can |nen |dong y )?|dung )(?:dat xe|goi xe)\b|^(?:(?:toi|minh|em) )?chua dong y(?: dau)?[.! ]*$/.test(
    text,
  )
}

export function clarifyAppointmentIntent(message: string) {
  const text = normalize(message)
  const selfTravel = appointmentSelfTravel(message)
  if (selfTravel) return `Bạn sẽ ${selfTravel}. Bạn có muốn mình xem giờ nên xuất phát không?`
  if (declinesRideReview(message)) {
    return 'Được, mình sẽ dừng ở đây. Khi nào muốn xem lại phương án đặt xe, bạn cứ nói nhé.'
  }
  if (
    /\b(dat xe|goi xe|chuyen xe|gia xe|gia cuoc)\b/.test(text) &&
    /\b(gia|bao nhieu tien|het bao nhieu|ton bao nhieu|ton phi)\b/.test(text)
  ) {
    return 'Mình chưa có giá cước cho chuyến này. Bạn có thể kiểm tra giá theo điểm đón và điểm đến trong ứng dụng gọi xe.'
  }
  if (/\b(khong|chang|chua) (?:muon |can )?di (?:bang )?(?:xe|grab|taxi)\b/.test(text)) {
    if (/\b(duoc khong|kip (?:gio|khong)|bao lau|may gio|neu)\b/.test(text)) return undefined
    return 'Bạn vẫn muốn tham dự chứ? Nếu có, bạn muốn tự đi hay cần mình gợi ý cách khác?'
  }
  if (
    /\b(khong muon di(?! (?:som|muon|tre|gap)\b)|khong di nua|khong tham du|toi se vang|muon bo cuoc hen)\b/.test(
      text,
    ) &&
    !/\bkhong muon bo cuoc hen\b/.test(text)
  ) {
    return 'Bạn muốn báo vắng cuộc hẹn, hay vẫn tham dự nhưng muốn đổi cách đi? Mình có thể giúp soạn lời nhắn nếu cần.'
  }
}

/** Offline fallback & stale-edit guard for batch calendar cancel commands (e.g. "Hủy tất cả lịch ngày mai"). */
export function isBatchCalendarCancelIntent(message: string) {
  const text = normalize(message)
  if (
    /^(?:khoan|dung|chua can|khong can|khong muon|khong huy|khong xoa)\b/.test(text) ||
    /^thoi(?:\s+(?:da|nhe|nha|dung|khong|bo|chua)\b|[,.;!?]|$)/.test(text)
  )
    return false
  return (
    /\b(?:huy|xoa|bo|don|don sach)\s+(?:giup\s+|ho\s+)?(?:toi\s+|minh\s+)?(?:tat ca|het|toan bo|sach|moi|cac|nhung)\s+(?:cac\s+|nhung\s+)?(?:lich|hen|su kien|cuoc hen|cuoc hop|buoi hop)\b/.test(
      text,
    ) ||
    /\b(?:huy|xoa)\s+(?:giup\s+|ho\s+)?(?:toi\s+|minh\s+)?(?:lich|hen|su kien|cuoc hen|cuoc hop|buoi hop)\s+(?:trong\s+)?(?:tat ca|het|toan bo)\b/.test(
      text,
    )
  )
}

export function calendarWriteIntent(message: string) {
  const text = normalize(message)
  if (
    /\b(soan|viet) (?:giup )?(loi|tin|tin nhan|email|thu|nhap)\b/.test(text) ||
    /^(?:khoan|dung|chua can|khong can|khong muon|khong huy|khong xoa)\b/.test(text) ||
    /^thoi(?:\s+(?:da|nhe|nha|dung|khong|bo|chua)\b|[,.;!?]|$)/.test(text)
  )
    return
  if (
    /\b(tao|them|len|dat|ghi|luu) (?:giup |ho )?(?:toi |minh )?(?:vao )?(?:mot )?(lich|su kien|cuoc hen|cuoc hop)\b/.test(
      text,
    )
  )
    return 'create'
  if (isBatchCalendarCancelIntent(message)) return 'manage'
  if (
    /\b(sua|doi|doi lai|doi gio|doi ngay|doi dia diem|doi ten|dieu chinh|dat lai|huy|xoa) (?:giup |ho )?(?:toi |minh )?(?:lai )?(?:cac |nhung |mot |cai |buoi )?(lich|hen|su kien|cuoc hen|cuoc hop|buoi hop)\b/.test(
      text,
    )
  )
    return 'manage'
  if (
    /\b(?:doi|chuyen|sua|dieu chinh|dat lai)\s+(?!(?:sang|thanh|den|toi|luc|vao|ve|hang|chi nhanh|mon|so luong|gio|gio hang|vi|tai khoan|abby|mat khau|don|tien|ngan sach|loai|set|cai|san pham)\b)[a-z0-9][a-z0-9\s]{1,50}?\s+(?:sang|thanh|den|toi|luc|vao)\s+(?:\d{1,2}(?:\s*(?:h|g|gio|:)(?:\s*\d{1,2})?|(?:\s*gio)?\s*ruoi)?|ngay\s+(?:mai|kia|mot|\d)|hom\s+nay|thu\s+[2-7]|chu\s+nhat|(?:hop\s+)?(?:online|truc\s+tuyen))\b/.test(
      text,
    )
  )
    return 'manage'
}

export function requestsAppointmentRecommendation(message: string) {
  const text = normalize(message)
  return (
    /^(?:(?:vay|the) )?(?:(?:ban )?(?:chon giup|chon ho)(?: toi| minh)?(?: di| nhe)?|ban chon (?:di|nhe)|tuy ban)$/.test(
      text,
    ) ||
    /\b(?:chon giup|chon ho|goi y)(?: toi| minh)? (?:mot )?(?:cach di|phuong an (?:di|di chuyen))(?: cho (?:cuoc hen|cuoc hop) nay)?$/.test(
      text,
    )
  )
}

export function asksLateAppointmentFallback(message: string) {
  const text = normalize(message)
  return (
    /\b(tre gio|qua gio|den muon|bao den muon|bao tre|di tre|di gap)\b/.test(text) ||
    (/\b(soan|viet)\b/.test(text) &&
      /\b(bao\s+(?:den\s+)?(?:muon|tre)|xin\s+(?:den\s+)?(?:muon|tre)|vang\s+mat)\b/.test(text))
  )
}

export function asksAppointmentAlternative(message: string) {
  const text = normalize(message)
  return (
    /\b(phuong an khac|cach di khac|cach khac|giai phap khac|lua chon khac|khong dat xe|khong di xe|huy chuyen|tu choi cuoc goi|bao ban|di bang gi|goi y cach)\b/.test(
      text,
    ) || asksLateAppointmentFallback(message)
  )
}

export function isAppointmentFollowUp(message: string) {
  const text = normalize(message)
  return (
    /^(?:(?:the|vay|con) )?(?:minh |toi )?(?:di (?:may gio|luc (?:may gio|nao)|gio nao)|may gio (?:minh |toi )?(?:nen |phai |can )?di)(?:[?!. ]*)$/.test(
      text,
    ) ||
    /^(?:con|vay|the)\b.*\b(dia diem|o dau|bao gio|gio nao|luc nao|may gio|link|phong hop|hinh thuc|online|truc tuyen|truc tiep|ghi chu)\b/.test(
      text,
    ) ||
    /^(?:o dau|dia diem(?: o dau)?|may gio|luc may gio|gio nao|hinh thuc(?: hop)?|hop (?:luc )?(?:may gio|gio nao|khi nao|o dau)|hop (?:online|truc tuyen|truc tiep)(?: hay .*)?|o dau va hop (?:truc tuyen|online).*|co (?:ghi chu|link).*|ghi chu(?: gi)?|link (?:hop|phong hop).*)[?!. ]*$/.test(
      text,
    ) ||
    /^(?:(?:the|vay|con) )?(?:no|cai nay|cai do|buoi do|hen do) (?:thi sao|o dau|luc may gio)[?!. ]*$/.test(
      text,
    )
  )
}

const affirmativeStarts = [
  'okela',
  'okie',
  'okay',
  'oke',
  'oki',
  'ok',
  'dong y',
  'tinh di',
  'xac nhan',
  'vang',
  'chot',
  'duoc',
  'uh',
  'um',
  'da',
  'co',
  'di',
  'nhe',
  'u',
]
const affirmativeFillers = [
  'giup minh',
  'giup toi',
  'tao di',
  'them di',
  'luu di',
  'luon',
  'nhe',
  'nha',
  'ban',
  'di',
]

function plainTokens(message: string) {
  let out = ''
  let spaced = true
  for (const ch of message.toLowerCase().normalize('NFD')) {
    const code = ch.charCodeAt(0)
    if (code >= 0x0300 && code <= 0x036f) continue
    const mapped = ch === 'đ' ? 'd' : ch
    const mappedCode = mapped.charCodeAt(0)
    const isAlnum =
      (mappedCode >= 97 && mappedCode <= 122) || (mappedCode >= 48 && mappedCode <= 57)
    if (isAlnum) {
      out += mapped
      spaced = false
    } else if (!spaced) {
      out += ' '
      spaced = true
    }
  }
  return out.trim()
}

function consumeAffirmativePhrase(text: string, phrases: string[]) {
  for (const phrase of phrases) {
    if (text === phrase) return ''
    if (text.startsWith(phrase + ' ')) return text.slice(phrase.length + 1)
  }
  return undefined
}

/** Match affirmative replies using normalized word prefixes instead of brittle regex patterns. */
export function isAffirmative(message: string) {
  let rest = consumeAffirmativePhrase(plainTokens(message), affirmativeStarts)
  if (rest === undefined) return false
  while (rest.length > 0) {
    const next = consumeAffirmativePhrase(rest, affirmativeFillers)
    if (next === undefined) return false
    rest = next
  }
  return true
}

const nonPersonalFollowUpTerms = [
  'abby',
  'nguyen lieu',
  'lam banh',
  'mua banh',
  'dat banh',
  'brownie',
  'set banh',
  'gio hang',
  'bot mi',
  'cacao',
  'matcha',
  'macaron',
  'socola',
  'chocolate',
  'tai chinh',
  'vi thu',
  'so du',
  'hoa don',
  'workshop',
  'pretix',
  'chot ve',
  'dang ky su kien',
  'tim su kien',
  'hoi thao',
  'trien lam',
  'concert',
]
const draftWithdrawExact = new Set([
  'thoi',
  'bo',
  'huy',
  'dung',
  'khong',
  'khoan',
  'bo qua',
  'thoi nhe',
  'thoi nha',
  'huy di',
  'bo di',
  'dung lai',
  'dung nhe',
  'dung huy',
  'khong huy',
  'chua can huy',
  'dung xoa',
  'khong xoa',
  'khong can',
  'khong tao',
  'khong them',
  'khong luu',
])
const draftWithdrawPhrases = [
  'ban nhap',
  'dung tao',
  'dung them',
  'dung luu',
  'dung sua',
  'dung huy',
  'dung xoa',
  'khong tao',
  'khong them',
  'khong luu',
  'khong huy',
  'khong xoa',
  'chua can huy',
  'thoi dung',
  'bo qua',
  'huy tao',
  'xoa nhap',
  'huy nhap',
]
const draftWithdrawStarts = new Set(['thoi', 'huy', 'bo', 'dung', 'khoan'])
const draftRevisionPhrases = [
  'ngay mot',
  'cuoi tuan',
  'tuan sau',
  'tuan toi',
  'thu hai',
  'thu ba',
  'thu tu',
  'thu nam',
  'thu sau',
  'thu bay',
  'chu nhat',
  'truc tuyen',
  'online',
  'ghi chu',
  'mo ta',
  'chuyen sang',
  'chuyen thanh',
  'sua sang',
  'sua thanh',
  'doi lich',
  'doi gio',
  'doi ngay',
  'doi ten',
  'them ghi chu',
  'them link',
  'o phong',
  'o quan',
  'cap nhat',
]

const calendarTargetWords = new Set([
  'lich',
  'hen',
  'su',
  'kien',
  'cuoc',
  'hop',
  'mai',
  'nay',
  'chieu',
  'sang',
  'toi',
  'trua',
  'tat',
  'toan',
])

/** Detect draft/edit cancellation or withdrawal phrasing without hijacking new calendar management commands. */
export function calendarDraftWithdrawal(message: string) {
  const tokens = plainTokens(message)
  if (!tokens) return false
  if (
    tokens.includes('dat xe') ||
    tokens.includes('goi xe') ||
    tokens.includes('tu di') ||
    tokens.includes('xe may')
  )
    return false
  if (draftWithdrawExact.has(tokens)) return true
  if (draftWithdrawPhrases.some((phrase) => tokens.includes(phrase))) return true
  if (calendarWriteIntent(message)) return false
  const words = tokens.split(' ')
  if (words.some((word) => calendarTargetWords.has(word))) return false
  return words.length <= 6 && draftWithdrawStarts.has(words[0])
}

export function calendarDraftFollowUp(message: string) {
  const tokens = plainTokens(message)
  if (nonPersonalFollowUpTerms.some((term) => tokens.includes(term))) return false
  if (calendarWriteIntent(message)) return false
  if (
    calendarDraftWithdrawal(message) ||
    draftRevisionPhrases.some((phrase) => tokens.includes(phrase))
  )
    return true
  const text = normalize(message)
  return (
    /\b(\d{1,2}\s*(?:gio|tieng|phut|h|g)|\d{1,2}:\d{2}|nua tieng|hom nay|ngay mai|ngay kia|bat dau|ket thuc|keo dai|thoi luong|dia diem|ten (?:su kien|la)|doi (?:ten|gio|sang|thanh)|moi (?:buoi|lich|cuoc|cai))\b/.test(
      text,
    ) ||
    /^[“"‘]/.test(message.trim()) ||
    /\b(?:tu|luc)\s+\d{1,2}\s*(?:gio|h|:)?\d{0,2}\s*(?:den|toi)\s+\d{1,2}\b/.test(text)
  )
}

export function routeAgentChat(
  message: string,
  hasAppointmentContext = false,
  hasShoppingContext = false,
): ChatRoute {
  const answer = targetedUnsupportedAnswer(message)
  if (answer) return { kind: 'unsupported', answer }
  const calendar = calendarWriteIntent(message)
  const text = normalize(calendar ? message.replace(/“[^”]*”|"[^"]*"|‘[^’]*’/g, ' ') : message)
  const matches: SupportedKind[] = []
  const addMatch = (kind: SupportedKind) => {
    if (!matches.includes(kind)) matches.push(kind)
  }
  const explicitWorkshop =
    /\b(workshop|pretix|hoi thao|trien lam|concert|talkshow)\b/.test(text) ||
    (!calendar &&
      /\b(?:chot|dat|mua|tim|dang ky|tham gia)\s+(?:ve\s+)?su kien\b|\b(?:chot|dat|mua|dang ky)\s+ve\b/.test(
        text,
      ))
  const explicitShopping =
    /\b(abby|nguyen lieu|gio hang|len gio|vao gio|ton kho|kiem ton|con hang|het hang|sku)\b/.test(
      text,
    )
  if (calendar) addMatch('personal')
  if (
    /\b(tai chinh|vi thu|vi dien tu|kiem tra vi|xem vi|trong vi|vi con|so du|tai khoan|hoa don|tien dien|tien nuoc|hoan (coc|ung)|doi soat|ung tien|chi tieu|kiem chi|ngan sach)\b/.test(
      text,
    ) ||
    text === 'vi'
  )
    addMatch('finance')
  if (
    /\b(ca nhan|cuoc hen|lich hen|lich hop|lich google|google calendar|lich papa|lich cua toi|xem lich|lich hom nay|lich ngay mai|lich tuan|lich sap toi|lich gi|lich nao|co hen|co hop|co lich|ranh luc nao|gio trong|cuoi tuan.*ranh|cuoc hop|buoi hop|hop online|hop voi|hop nhom|link hop|phong hop|nha van hoa thanh nien|gio hop|bao gio hop)\b/.test(
      text,
    ) ||
    text === 'lich'
  )
    addMatch('personal')
  if (
    /\b(abby|nguyen lieu|lam banh|mua banh|dat banh|banh ngot|brownie|set banh|gio hang|len gio|vao gio|ton kho|kiem ton|con hang|het hang|sku|flan|macaron|cookie|bot mi|cacao|ca cao|matcha|kem whipping|socola|so co la|chocolate)\b/.test(
      text,
    ) &&
    (!explicitWorkshop || explicitShopping)
  )
    addMatch('shopping')
  if (explicitWorkshop) addMatch('workshop')
  if (matches.length === 1) return { kind: matches[0] }
  if (matches.length > 1)
    return {
      kind: 'unsupported',
      answer:
        'Mình thấy bạn đang hỏi nhiều việc. Bạn muốn xử lý cuộc hẹn, giỏ Abby hay ví thử trước?',
    }
  if (
    hasShoppingContext &&
    (/\b(?:cai|mon|set|loai|san pham) (?:dau tien|thu (?:[1-9]\d?|nhat|hai|ba|tu|bon|nam)|nay|do)\b/.test(
      text,
    ) ||
      /\b(?:gia bao nhieu|bao nhieu tien|con o dau|con o .+ khong|xem anh|co anh khong|\d{1,2} me)\b/.test(
        text,
      ))
  )
    return { kind: 'shopping' }
  if (
    hasAppointmentContext &&
    (clarifyAppointmentIntent(message) ||
      requestsAppointmentRecommendation(message) ||
      asksAppointmentAlternative(message) ||
      isAppointmentFollowUp(message) ||
      /\b(di luc (may|nao)|di gio nao|khi nao (?:can |nen |phai )?di|nen di|khoi hanh|du bao mua|kha nang mua|thoi tiet|co mua khong|neu mua|troi mua|mang o|mang ao mua|den muon|tre gio|kip gio|kip khong|o dau|dia diem|ghi chu|chuan bi gi|truc tuyen|online|truc tiep|phong hop|link hop|vao hop|cach di|xuat phat|phuong an|bao lau|du phong|chuyen xe|xe da|xe cua|tinh trang xe|diem di|diem den|thoi gian di chuyen|tinh tuyen|xac nhan diem|tinh phuong an)\b/.test(
        text,
      ) ||
      /^(the |vay |con )?(no|cai nay|cai do|buoi do|hen do) (thi sao|o dau|luc may gio)$/.test(
        text,
      ))
  )
    return { kind: 'personal' }
  return { kind: 'unsupported', answer: unavailable }
}
