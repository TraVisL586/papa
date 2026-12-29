import { readWallet } from '../../../wallet/routes.mjs'
import { readRepayment, readRepaymentInTransaction } from '../../../repayments/routes.mjs'
import { detectionPolicyVersion } from '../../../repayments/follow-up-policy.mjs'
import { runFinanceAgent } from './finance-agent.mjs'
import { createAdaptiveRepository } from '../../memory/adaptive-repository.js'

export function financeReaders(pool, ownerId, cart, requireAccount = false) {
  return {
    wallet: (client = pool) => readWallet(client ?? pool, ownerId),
    cart,
    adaptive: async () =>
      pool ? createAdaptiveRepository(pool, requireAccount).financeContext(ownerId) : {},
    case: (id, client) =>
      client ? readRepaymentInTransaction(client, ownerId, id) : readRepayment(pool, ownerId, id),
    async cases() {
      if (!pool) return []
      const { rows } = await pool.query(
        `SELECT id FROM finance_repayment_cases
        WHERE recipient = $1 AND archived_view IS NULL
        AND (evidence->>'kind'<>'memo' OR scenario IS NOT NULL OR status IN ('missing','settled')
          OR (evidence#>>'{detection,policyVersion}'=$2 AND evidence#>>'{detection,choice}'='review_receivable'))
        ORDER BY review_at, id LIMIT 20`,
        [ownerId, String(detectionPolicyVersion)],
      )
      return (await Promise.all(rows.map((row) => readRepayment(pool, ownerId, row.id)))).filter(
        (record) => record && (!record.detection || record.detection.state === 'verified'),
      )
    },
  }
}

export async function answerFinanceTask(task, readers, options) {
  return runFinanceAgent(task, readers, options)
}
