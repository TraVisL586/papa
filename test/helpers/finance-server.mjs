import pg from 'pg'
import Fastify from 'fastify'
import { randomUUID } from 'node:crypto'
import { runMigrations } from '../../migrations/migrate.mjs'
import { createGuests } from '../../dist/backend/platform/guest.mjs'
import { registerNotifications } from '../../dist/backend/modules/notifications/routes.mjs'
import {
  readRepaymentAgentContext,
  registerRepayments,
} from '../../dist/backend/modules/repayments/routes.mjs'
import { registerRepaymentAgent } from '../../dist/backend/modules/agent/subagents/finance/repayment.mjs'
import { registerWallet } from '../../dist/backend/modules/wallet/routes.mjs'
import { registerFinanceStudio } from '../../dist/backend/modules/wallet/studio.mjs'

// Deterministic Decision answers for fixture IDs, not a production classification fallback.
export async function openFinanceFixture({ historyDecision } = {}) {
  const original = process.env.DATABASE_URL
  const database = 'finance_flow_' + randomUUID().replaceAll('-', '')
  const admin = new pg.Client({ connectionString: original })
  await admin.connect()
  await admin.query('CREATE DATABASE ' + database)
  const url = new URL(original)
  url.pathname = '/' + database
  process.env.DATABASE_URL = url.href
  process.env.HOST = '127.0.0.1'
  process.env.PAPA_FINANCE_DEMO = '1'
  process.env.PAPA_STOCK_DEMO = '1'
  const app = Fastify()
  const close = async () => {
    await app.close()
    process.env.DATABASE_URL = original
    await admin.query('DROP DATABASE ' + database + ' WITH (FORCE)')
    await admin.end()
  }
  try {
    await runMigrations({ connectionString: url.href, logger() {} })
    const guest = createGuests()
    const services = registerNotifications(app, guest)
    const onTransaction = registerRepayments(app, guest, services, {
      historyDecision:
        historyDecision ??
        (async (state) =>
          state.candidates.map((row) => ({
            id: row.id,
            choice: row.id.startsWith('studio:ordinary:')
              ? 'ordinary_expense'
              : 'review_receivable',
            confidence: 0.65,
          }))),
    })
    const onChange = (client, owner) => onTransaction.onLedgerChange(client, owner)
    registerRepaymentAgent(app, guest, {
      readContext: (owner, id, transactionId) =>
        readRepaymentAgentContext(services.pool, owner, id, transactionId),
    })
    registerWallet(app, guest, services.pool, onTransaction, onChange)
    registerFinanceStudio(app, guest, services.pool, onChange)
    const base = await app.listen({ port: 0, host: '127.0.0.1' })
    return { base, close, pool: services.pool }
  } catch (error) {
    await close()
    throw error
  }
}
