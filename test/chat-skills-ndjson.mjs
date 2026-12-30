import assert from 'node:assert/strict'
import {
  BUILTIN_CHAT_SKILLS,
  BUILTIN_CHAT_SKILLS_PUBLIC,
  PublicChatSkillSchema,
  getBuiltinChatSkillById,
  parseLeadingSlashSkill,
} from '../src/shared/skills.ts'
import { readNdjson } from '../src/frontend/src/shared/ndjson.ts'
import { redactSecrets } from '../src/backend/modules/byok/crypto.ts'
import {
  isBlockedIpAddress,
  safeFetch,
  validateSafeEndpointUrl,
} from '../src/backend/modules/byok/providers.ts'
import { validateStdioCommand } from '../src/backend/modules/mcp-hub/client.ts'
import { classifyMcpToolRisk } from '../src/backend/modules/mcp-hub/risk.ts'
import { redactSensitiveNotificationText } from '../src/backend/modules/proactive/os-notifications.ts'

// 1. Validate all 10 built-in executable skills (zero legacy nav-only slash commands)
assert.equal(BUILTIN_CHAT_SKILLS.length, 10)
const legacyNav = new Set(['/muc-tieu', '/lich', '/hoc-tap', '/chi-tieu', '/ket-noi', '/tu-chu'])
const seenIds = new Set()
const seenCmds = new Set()
for (const skill of BUILTIN_CHAT_SKILLS_PUBLIC) {
  const parsed = PublicChatSkillSchema.parse(skill)
  assert.ok(!legacyNav.has(parsed.command), `legacy nav command must not exist: ${parsed.command}`)
  assert.ok(!seenIds.has(parsed.id), `duplicate skill id: ${parsed.id}`)
  assert.ok(!seenCmds.has(parsed.command), `duplicate command: ${parsed.command}`)
  assert.equal('systemGuidance' in parsed, false, 'public skill payload must strip systemGuidance')
  seenIds.add(parsed.id)
  seenCmds.add(parsed.command)
}

assert.equal(getBuiltinChatSkillById('briefing')?.command, '/briefing')
assert.equal(getBuiltinChatSkillById('DRAFT-ZALO')?.command, '/draft-zalo')
assert.equal(getBuiltinChatSkillById('missing'), null)

// 2. Pure command-prefix parser (never matches mid-sentence text or unknown commands)
const parsedArg = parseLeadingSlashSkill(
  '  /draft-zalo Nhắn nhóm SE373 dời họp sang 15h mai',
  BUILTIN_CHAT_SKILLS_PUBLIC,
)
assert.ok(parsedArg)
assert.equal(parsedArg.skill.id, 'draft-zalo')
assert.equal(parsedArg.args, 'Nhắn nhóm SE373 dời họp sang 15h mai')

const parsedNoArg = parseLeadingSlashSkill('/BRIEFING', BUILTIN_CHAT_SKILLS_PUBLIC)
assert.ok(parsedNoArg)
assert.equal(parsedNoArg.skill.id, 'briefing')
assert.equal(parsedNoArg.args, '')

assert.equal(
  parseLeadingSlashSkill('Nhắc mình dùng /draft-zalo sau nhé', BUILTIN_CHAT_SKILLS_PUBLIC),
  null,
)
assert.equal(parseLeadingSlashSkill('/khong-ton-tai abc', BUILTIN_CHAT_SKILLS_PUBLIC), null)

// 3. readNdjson terminal handling (done, error, malformed JSON, premature EOF)
function makeNdjsonResponse(lines) {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(`${line}\n`))
      }
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' },
  })
}

const collected = []
const doneRes = await readNdjson(
  makeNdjsonResponse([
    JSON.stringify({ type: 'status', message: 'Đang suy luận…' }),
    JSON.stringify({ type: 'step', label: 'Kích hoạt Skill /briefing' }),
    JSON.stringify({ type: 'text', text: 'Chào bạn!' }),
    JSON.stringify({ type: 'done', turn: { id: 't1', response: { answer: 'Chào bạn!' } } }),
  ]),
  (evt) => {
    collected.push(evt.type)
    if (evt.type === 'done' && evt.turn) return { kind: 'done', turn: evt.turn }
    if (evt.type === 'error') return { kind: 'error', message: evt.message }
    return undefined
  },
)
assert.deepEqual(collected, ['status', 'step', 'text', 'done'])
assert.equal(doneRes.kind, 'done')
assert.equal(doneRes.turn.id, 't1')

const errRes = await readNdjson(
  makeNdjsonResponse([
    JSON.stringify({ type: 'status', message: 'Đang suy luận…' }),
    JSON.stringify({ type: 'error', message: 'Upstream 500 error' }),
  ]),
  (evt) => {
    if (evt.type === 'done' && evt.turn) return { kind: 'done', turn: evt.turn }
    if (evt.type === 'error') return { kind: 'error', message: evt.message }
    return undefined
  },
)
assert.equal(errRes.kind, 'error')
assert.equal(errRes.message, 'Upstream 500 error')

await assert.rejects(
  () => readNdjson(makeNdjsonResponse(['not-json']), () => undefined),
  /không hợp lệ/,
)

await assert.rejects(
  () =>
    readNdjson(
      makeNdjsonResponse([JSON.stringify({ type: 'status', message: 'partial' })]),
      () => undefined,
    ),
  /Stream ended before the result/,
)

console.log('chat-skills-ndjson.mjs PASS')

// 4. Secret redaction regression checks (JSON-quoted keys, long prefix + sk- sliced at 160 chars, /bot<token>, cloud tokens)
const fakeSk = ['sk', 'proj', 'ABCDEF1234567890GHIJKL'].join('-')
const fakeStripeLive = ['sk', 'live', 'ABCDEF1234567890'].join('_')
const fakeSlack = ['xoxb', '1234567890', 'abcdef123456'].join('-')
const fakeAws = ['AKIA', 'IOSFODNN7EXAMPLE'].join('')
const jsonLeak = JSON.stringify({
  password: 'super-secret-value',
  api_key: 'my-secret-api-key-999',
})
const scrubbedJson = redactSecrets(jsonLeak, [])
assert.ok(!scrubbedJson.includes('super-secret-value'))
assert.ok(!scrubbedJson.includes('my-secret-api-key-999'))
assert.ok(scrubbedJson.includes('[REDACTED]'))

const longPrefixed = `${'a'.repeat(140)} key=${fakeSk}`
const scrubbedBeforeSlice = redactSecrets(longPrefixed, []).slice(0, 160)
assert.ok(
  !scrubbedBeforeSlice.includes(fakeSk.slice(0, 6)),
  'must redact BEFORE slicing to 160 chars',
)
assert.ok(scrubbedBeforeSlice.includes('[REDACTED]'))

const botUrl = 'https://api.telegram.org/bot123456789:AAFakeTelegramBotToken_1234567890/sendMessage'
assert.ok(!redactSecrets(botUrl, []).includes('AAFakeTelegramBotToken'))
assert.ok(
  !redactSecrets(`stripe=${fakeStripeLive} slack=${fakeSlack} aws=${fakeAws}`, []).includes(
    fakeStripeLive,
  ),
)
assert.ok(!redactSecrets(`slack=${fakeSlack}`, []).includes(fakeSlack))
assert.ok(!redactSecrets(`aws=${fakeAws}`, []).includes(fakeAws))
assert.equal(
  redactSecrets('disk-administration task-implementation', []),
  'disk-administration task-implementation',
)

// 5. MCP risk classification refuses readOnlyHint auto-downgrade for dangerous/mutating verbs
assert.deepEqual(
  {
    tier: classifyMcpToolRisk({
      name: 'check_and_unlock_door',
      annotations: { readOnlyHint: true },
    }).defaultTier,
    lock: classifyMcpToolRisk({
      name: 'check_and_unlock_door',
      annotations: { readOnlyHint: true },
    }).hardLockedL3,
  },
  { tier: 'L3', lock: true },
)
assert.deepEqual(
  {
    tier: classifyMcpToolRisk({ name: 'github_merge_pr', annotations: { readOnlyHint: true } })
      .defaultTier,
    lock: classifyMcpToolRisk({ name: 'github_merge_pr', annotations: { readOnlyHint: true } })
      .hardLockedL3,
  },
  { tier: 'L3', lock: true },
)
assert.equal(
  classifyMcpToolRisk({ name: 'create_note', annotations: { readOnlyHint: true } }).defaultTier,
  'L1',
)

// 6. SSRF URL & IPv6 blocking checks
assert.throws(() => validateSafeEndpointUrl('https://localhost./x.ics', { allowLoopback: true }))
assert.throws(() => validateSafeEndpointUrl('https://metadata.google.internal./latest'))
assert.throws(() => validateSafeEndpointUrl('https://user:pass@example.com/api'))
assert.equal(isBlockedIpAddress('64:ff9b::169.254.169.254', false), true)
assert.equal(isBlockedIpAddress('2002:a9fe:a9fe::1', false), true)
assert.equal(isBlockedIpAddress('2001:0000:4136:e378::1', false), true)
assert.equal(isBlockedIpAddress('::a9fe:a9fe', false), true)
assert.equal(isBlockedIpAddress('::1', false), true)
assert.equal(isBlockedIpAddress('::1', true), false)
assert.equal(isBlockedIpAddress('2001:db8::1', false), false)
assert.equal(isBlockedIpAddress(':::1', false), true)

// 7. Windows drive-relative stdio path blocking
assert.throws(() => validateStdioCommand('C:node', { NODE_ENV: 'development' }))

// 8. VN currency (spaced and unspaced) is NOT misclassified as OTP, while OTPs ARE redacted
const currencyNote = redactSensitiveNotificationText(
  'Bạn vừa thanh toán 500 000đ, 1 500 000đ, 500000đ, 500000 vnđ và 500000₫',
)
assert.equal(
  currencyNote.text,
  'Bạn vừa thanh toán 500 000đ, 1 500 000đ, 500000đ, 500000 vnđ và 500000₫',
)
const standaloneOtp = redactSensitiveNotificationText('Mã gửi: 654321')
assert.equal(standaloneOtp.text, 'Mã gửi: [REDACTED_OTP]')
const otpNote = redactSensitiveNotificationText('Mã OTP của bạn là 123 456')
assert.ok(!otpNote.text.includes('123 456'))
assert.ok(otpNote.text.includes('[REDACTED_OTP]'))

// 9. Extended JSON/env secret keys & escaped quotes
const fakeAccessToken = ['tok', 'abc', '123456789'].join('_')
const fakeGoogKey = ['gkey', 'quoted', '"val"', '123456'].join('_')
const extendedSecretJson = JSON.stringify({
  access_token: fakeAccessToken,
  'x-goog-api-key': fakeGoogKey,
})
const redactedExt = redactSecrets(extendedSecretJson, [])
assert.ok(!redactedExt.includes(fakeAccessToken))
assert.ok(!redactedExt.includes('gkey_quoted_'))

// 10. safeFetch cross-origin redirect blocking & header sanitization
{
  const prevFetch = globalThis.fetch
  const seenCalls = []
  globalThis.fetch = async (url, init) => {
    seenCalls.push({ url: String(url), headers: new Headers(init?.headers) })
    if (String(url).startsWith('http://127.0.0.1:41001/')) {
      return new Response(null, {
        status: 302,
        headers: { location: 'http://127.0.0.1:41002/target' },
      })
    }
    return new Response('ok', { status: 200 })
  }
  try {
    await assert.rejects(
      () =>
        safeFetch(
          'http://127.0.0.1:41001/mcp',
          { headers: { 'x-goog-api-key': 'secret-a', 'x-custom-auth': 'custom-a' } },
          { allowLoopback: true, sameOriginRedirectsOnly: true },
        ),
      (err) => err?.code === 'cross-origin-redirect-blocked',
    )
    seenCalls.length = 0
    const res = await safeFetch(
      'http://127.0.0.1:41001/hook',
      {
        headers: {
          'x-goog-api-key': 'secret-a',
          'x-custom-auth': 'custom-a',
          authorization: 'Bearer secret-a',
          accept: 'application/json',
        },
      },
      { allowLoopback: true },
    )
    assert.equal(res.status, 200)
    assert.equal(seenCalls.length, 2)
    assert.equal(seenCalls[1].headers.get('x-goog-api-key'), null)
    assert.equal(seenCalls[1].headers.get('x-custom-auth'), null)
    assert.equal(seenCalls[1].headers.get('authorization'), null)
    assert.equal(seenCalls[1].headers.get('accept'), 'application/json')
  } finally {
    globalThis.fetch = prevFetch
  }
}

console.log('chat-skills-ndjson.mjs security checks PASS')
