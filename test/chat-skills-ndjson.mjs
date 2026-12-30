import assert from 'node:assert/strict'
import {
  BUILTIN_CHAT_SKILLS,
  BUILTIN_CHAT_SKILLS_PUBLIC,
  PublicChatSkillSchema,
  getBuiltinChatSkillById,
  parseLeadingSlashSkill,
} from '../src/shared/skills.ts'
import { readNdjson } from '../src/frontend/src/shared/ndjson.ts'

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
