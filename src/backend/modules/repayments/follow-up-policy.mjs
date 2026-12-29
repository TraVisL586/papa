import { createHash } from 'node:crypto'
export const detectionPolicyVersion = 6

// Discovery, reconciliation and delivery have separate responsibilities. An incoming
// transfer is evidence to recheck, never by itself a reason to ask the user.
export function shouldAskRepayment(record) {
  if (record.detection && record.detection.state !== 'verified') return false
  if (['settled', 'archived'].includes(record.status) || record.remainingVnd === 0) return false
  // For an unknown target we cannot assert a balance, but a verified return of the
  // entire advance is enough to suppress a potentially unnecessary question.
  if (record.kind === 'memo' && record.receivedVnd >= record.advance.amountVnd) return false
  return true
}

export function relatedReturns(row, returns) {
  return returns.filter((entry) => {
    if (row.reference && entry.reference) return entry.reference === row.reference
    return (
      (row.senderId && entry.senderId === row.senderId) || (row.label && entry.label === row.label)
    )
  })
}

export function historyAssessmentKey(row, { recentReturns, modelName, sourceDocuments = [] }) {
  const related = relatedReturns(row, recentReturns)
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
  return createHash('sha256')
    .update(
      'finance-history-v' +
        detectionPolicyVersion +
        ':' +
        JSON.stringify({
          row,
          related,
          modelName,
          sourceDocuments: sourceDocuments.filter((doc) => doc.advanceId === row.id),
        }),
    )
    .digest('hex')
}
