import assert from 'node:assert/strict'
import { rankMcpTools } from '../src/backend/modules/mcp-hub/discovery.ts'
import { classifyMcpToolRisk } from '../src/backend/modules/mcp-hub/risk.ts'
import { parseIcsDeadlines } from '../src/backend/modules/study/ics-parser.ts'

// 1. Risk classifier invariants
assert.equal(classifyMcpToolRisk({ name: 'send_message' }).hardLockedL3, true)
assert.equal(classifyMcpToolRisk({ name: 'delete_document' }).hardLockedL3, true)
assert.equal(classifyMcpToolRisk({ name: 'run_command' }).hardLockedL3, true)
assert.equal(
  classifyMcpToolRisk({ name: 'custom_wipe', annotations: { destructiveHint: true } }).hardLockedL3,
  true,
)
assert.equal(
  classifyMcpToolRisk({ name: 'get_grades', annotations: { readOnlyHint: true } }).defaultTier,
  'L0',
)
assert.equal(classifyMcpToolRisk({ name: 'create_note' }).defaultTier, 'L1')

// 2. Bilingual phrase-alias ranking (no "bai" collision between music and assignments)
const catalog = [
  {
    id: '1',
    serverId: 's1',
    serverSlug: 'spotify',
    serverName: 'Spotify',
    toolName: 'search_tracks',
    title: 'Search Tracks',
    description: 'Search songs and tracks on Spotify',
    inputSchema: {},
    defaultTier: 'L0',
    hardLockedL3: false,
    tags: ['spotify', 'music', 'track'],
  },
  {
    id: '2',
    serverId: 's2',
    serverSlug: 'moodle',
    serverName: 'Courses UIT',
    toolName: 'get_assignments',
    title: 'Get Assignments',
    description: 'Fetch course assignments and homework deadlines',
    inputSchema: {},
    defaultTier: 'L0',
    hardLockedL3: false,
    tags: ['moodle', 'assignment', 'deadline'],
  },
  {
    id: '3',
    serverId: 's3',
    serverSlug: 'zalo',
    serverName: 'Zalo Local',
    toolName: 'list_unread',
    title: 'List Unread Messages',
    description: 'Read unread messages from Zalo conversations',
    inputSchema: {},
    defaultTier: 'L0',
    hardLockedL3: false,
    tags: ['zalo', 'unread', 'messages'],
  },
]
assert.equal(rankMcpTools(catalog, 'tìm bài hát để nghe nhạc', 3)[0]?.toolName, 'search_tracks')
assert.equal(
  rankMcpTools(catalog, 'kiểm tra bài tập sắp nộp môn học', 3)[0]?.toolName,
  'get_assignments',
)
assert.equal(rankMcpTools(catalog, 'xem tin nhắn chưa đọc', 3)[0]?.toolName, 'list_unread')

// Disabled tools must never be returned
const withDisabled = [{ ...catalog[0], policyMode: 'disabled' }]
assert.equal(rankMcpTools(withDisabled, 'spotify music', 3).length, 0)

// 3. RFC 5545 .ics parser (unfolding, TZID, date-only, HTML entities)
const ics = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:uit-01@courses.uit.edu.vn',
  'SUMMARY:SE373 - Lab 2: Prompt &amp; Tool',
  '  Evaluation',
  'CATEGORIES:SE373.P11',
  'DTSTART;TZID=Asia/Ho_Chi_Minh:20261230T090000',
  'DTEND;TZID=Asia/Ho_Chi_Minh:20261230T110000',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:uit-02@courses.uit.edu.vn',
  'SUMMARY:CS329: Final Exam',
  'DTSTART:20261231',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n')
const events = parseIcsDeadlines(ics)
assert.equal(events.length, 2)
assert.equal(events[0].courseName, 'SE373.P11')
assert.equal(events[0].title, 'SE373 - Lab 2: Prompt & Tool Evaluation')
assert.equal(events[0].dueAt, '2026-12-30T04:00:00.000Z')
assert.equal(events[1].courseName, 'CS329')
assert.equal(events[1].dueAt, '2026-12-31T16:59:00.000Z')

console.log('mcp-discovery-ics.mjs PASS')
