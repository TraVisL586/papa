import assert from 'node:assert/strict'
import pg from 'pg'
import { buildApp } from '../dist/backend/app.js'
import { parseIcsDeadlines } from '../dist/backend/modules/study/ics-parser.js'

const { Pool } = pg
const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5436/papa'
const pool = new Pool({ connectionString: DATABASE_URL })
const app = buildApp({ pool })

const dueSoonIso = new Date(Date.now() + 18 * 3_600_000)
const icsDueCompact = dueSoonIso.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z'

const sampleUitIcs = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Courses UIT//Moodle Calendar//EN',
  'BEGIN:VEVENT',
  'UID:uit-cs329-lab3@courses.uit.edu.vn',
  'SUMMARY:CS329 - Assignment 3: MCP Tool',
  '  Evaluation',
  'CATEGORIES:CS329.P11',
  'DESCRIPTION:Submit report and benchmark',
  '  JSON',
  `DTSTART:${icsDueCompact}`,
  `DTEND:${icsDueCompact}`,
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n')

try {
  // 1. Pure RFC 5545 parsing with line unfolding
  const parsed = parseIcsDeadlines(sampleUitIcs)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].courseName, 'CS329.P11')
  assert.equal(parsed[0].title, 'CS329 - Assignment 3: MCP Tool Evaluation')
  assert.equal(parsed[0].description, 'Submit report and benchmark JSON')

  // 2. Study feed upload -> deadline persisted + proactive signal emitted
  const feedRes = await app.inject({
    method: 'POST',
    url: '/api/study/feeds',
    payload: { label: 'Courses UIT Test', rawIcs: sampleUitIcs },
  })
  assert.equal(feedRes.statusCode, 201)
  const cookie = feedRes.headers['set-cookie']?.toString().split(';')[0]
  assert.equal(feedRes.json().upserted, 1)
  assert.equal(feedRes.json().signaled, 1)
  const feedId = feedRes.json().feed.id

  // 3. Expenses + monthly budget threshold signal (>=80%)
  const budgetRes = await app.inject({
    method: 'PUT',
    url: '/api/expenses/budgets',
    headers: cookie ? { cookie } : {},
    payload: { category: '__total__', limitVnd: 1_000_000 },
  })
  assert.equal(budgetRes.statusCode, 200)

  const expRes = await app.inject({
    method: 'POST',
    url: '/api/expenses',
    headers: cookie ? { cookie } : {},
    payload: { amountVnd: 850_000, kind: 'expense', category: 'food', note: 'Groceries' },
  })
  assert.equal(expRes.statusCode, 201)
  assert.equal(expRes.json().budgetSignalEmitted, true)
  assert.equal(expRes.json().summary.budgetUtilizationPct, 85)

  // 4. Recurring bill optimistic version lock (409 on stale version)
  const dueDate = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10)
  const billRes = await app.inject({
    method: 'POST',
    url: '/api/expenses/bills',
    headers: cookie ? { cookie } : {},
    payload: { label: 'Internet', amountVnd: 250_000, dueDay: 15, nextDueDate: dueDate },
  })
  assert.equal(billRes.statusCode, 201)
  const billId = billRes.json().bill.id

  const stalePatch = await app.inject({
    method: 'PATCH',
    url: `/api/expenses/bills/${billId}`,
    headers: cookie ? { cookie } : {},
    payload: { amountVnd: 300_000, version: 99 },
  })
  assert.equal(stalePatch.statusCode, 409)

  // 5. User-defined proactive watcher creation & run
  const watcherRes = await app.inject({
    method: 'POST',
    url: '/api/watchers',
    headers: cookie ? { cookie } : {},
    payload: {
      name: 'Deadline 48h Watch',
      sourceKind: 'study_ics',
      intervalMinutes: 30,
      conditionSpec: { withinHours: 48 },
    },
  })
  assert.equal(watcherRes.statusCode, 201)
  const watcherId = watcherRes.json().watcher.id

  const runRes = await app.inject({
    method: 'POST',
    url: `/api/watchers/${watcherId}/run`,
    headers: cookie ? { cookie } : {},
  })
  assert.equal(runRes.statusCode, 200)
  assert.equal(runRes.json().triggered, true)

  // Cleanup owner data
  const {
    rows: [fRow],
  } = await pool.query('SELECT owner_id FROM study_ics_feeds WHERE id = $1::uuid', [feedId])
  const ownerId = fRow.owner_id
  for (const tbl of [
    'proactive_watchers',
    'proactive_attention_log',
    'proactive_action_ledger',
    'life_signals',
    'recurring_bills',
    'expense_entries',
    'monthly_budgets',
    'study_deadlines',
    'study_ics_feeds',
  ]) {
    await pool.query(`DELETE FROM ${tbl} WHERE owner_id = $1`, [ownerId])
  }

  console.log('study-expenses-watchers.local.mjs PASS')
} finally {
  await app.close()
  await pool.end()
}
