import assert from 'node:assert/strict'
import { GenerativeWidgetSchema, HitlActionSchema } from '../src/shared/generative-ui.ts'
import { isHardLockedActionClass } from '../src/shared/proactive.ts'

// 1. generic.kv_card
const kv = GenerativeWidgetSchema.safeParse({
  id: 'kv-1',
  type: 'generic.kv_card',
  domain: 'finance',
  source: 'live',
  version: 1,
  title: 'Budget overview',
  data: {
    metrics: [
      { label: 'Spent', value: '4.400.000đ', tone: 'warn', mono: true },
      { label: 'Limit', value: '5.000.000đ', tone: 'neutral', mono: true },
    ],
  },
  hitlActions: [],
})
assert.equal(kv.success, true, 'generic.kv_card should pass validation')

// 2. generic.table
const tbl = GenerativeWidgetSchema.safeParse({
  id: 'tbl-1',
  type: 'generic.table',
  domain: 'mcp',
  source: 'live',
  version: 1,
  title: 'Spotify tracks',
  data: {
    columns: [
      { key: 'title', label: 'Track' },
      { key: 'duration', label: 'Time', align: 'right' },
    ],
    rows: [{ title: 'Lofi Study', duration: '3:12' }],
  },
  hitlActions: [],
})
assert.equal(tbl.success, true, 'generic.table should pass validation')

// 3. generic.checklist
const cl = GenerativeWidgetSchema.safeParse({
  id: 'cl-1',
  type: 'generic.checklist',
  domain: 'study',
  source: 'live',
  version: 1,
  title: 'UIT Deadlines',
  data: {
    items: [{ id: 'd1', title: 'Lab 3', subtitle: 'CS329', badge: '18h', urgency: 'attention' }],
  },
  hitlActions: [],
})
assert.equal(cl.success, true, 'generic.checklist should pass validation')

// 4. generic.timeline
const tl = GenerativeWidgetSchema.safeParse({
  id: 'tl-1',
  type: 'generic.timeline',
  domain: 'personal',
  source: 'live',
  version: 1,
  title: 'Today schedule',
  data: {
    entries: [{ id: 'e1', timeLabel: '09:00', title: 'Sprint sync', tag: 'Google' }],
  },
  hitlActions: [],
})
assert.equal(tl.success, true, 'generic.timeline should pass validation')

// 5. generic.media_card (Zalo draft helper)
const mc = GenerativeWidgetSchema.safeParse({
  id: 'mc-1',
  type: 'generic.media_card',
  domain: 'personal',
  source: 'live',
  version: 1,
  title: 'Zalo draft',
  data: {
    kind: 'draft',
    title: 'Thầy hướng dẫn',
    body: 'Em xin phép gửi báo cáo trễ 1 ngày ạ.',
    copyText: 'Em xin phép gửi báo cáo trễ 1 ngày ạ.',
  },
  hitlActions: [],
})
assert.equal(mc.success, true, 'generic.media_card should pass validation')

// 6. generic.action_confirm (L3 hard-locked MCP tool)
const ac = GenerativeWidgetSchema.safeParse({
  id: 'ac-1',
  type: 'generic.action_confirm',
  domain: 'mcp',
  source: 'live',
  version: 1,
  title: 'Confirm Zalo send',
  data: {
    serviceName: 'Zalo Local',
    toolName: 'send_message',
    tier: 'L3',
    riskReason: 'External messaging requires direct HITL confirmation.',
    previewFields: [{ label: 'To', value: 'Minh' }],
  },
  hitlActions: [],
})
assert.equal(ac.success, true, 'generic.action_confirm should pass validation')

// Negative tests
assert.equal(
  GenerativeWidgetSchema.safeParse({
    id: 'bad-url',
    type: 'generic.media_card',
    domain: 'mcp',
    source: 'live',
    version: 1,
    title: 'Bad link',
    data: { kind: 'link', title: 'x', externalUrl: 'javascript:alert(1)' },
    hitlActions: [],
  }).success,
  false,
  'javascript: URL must be rejected',
)

assert.equal(
  HitlActionSchema.safeParse({
    id: 'bad-disabled',
    kind: 'chat_prompt',
    label: 'Blocked',
    variant: 'secondary',
    disabled: true,
    prompt: 'hello',
    mode: 'send',
  }).success,
  false,
  'disabled action without reason/guardCode must be rejected',
)

// L3 hard-lock checks
for (const cls of [
  'stripe_checkout',
  'pretix_submit',
  'calendar_external_write',
  'external_call_or_message',
  'account_delete',
  'mcp_l3_tool_call',
  'os_external_action',
  'mcp_l3:zalo:send_message',
]) {
  assert.equal(isHardLockedActionClass(cls), true, `${cls} must remain hard-locked L3`)
}
assert.equal(isHardLockedActionClass('study_block_plan'), false)

console.log('generic-genui.mjs PASS')
