const validAmount = (value) => Number.isSafeInteger(value) && value > 0
const reasons = {
  pending_posting: 'Tiền về đang chờ ghi sổ',
  missing_reference: 'Thiếu mã tham chiếu xác định đúng hồ sơ',
  ambiguous_reference: 'Mã tham chiếu trùng ở nhiều khoản ứng, cần xác nhận hồ sơ',
  unknown_participant: 'Có mã hồ sơ nhưng chưa xác minh người chuyển thuộc nhóm',
  amount_exceeds_remaining: 'Số tiền vượt phần còn lại theo dữ kiện đã xác nhận',
  matched_participant: 'Đã ghi sổ, đúng mã hồ sơ và người chuyển thuộc nhóm',
  matched_reference: 'Đã ghi sổ và đúng mã của hồ sơ',
}
const reasonCodes = new Map(Object.entries(reasons).map(([code, reason]) => [reason, code]))
export const repaymentReasonCode = (reason) => reasonCodes.get(reason) ?? null

export function reconcileRepayment(evidence, transfers, asOf, archivedReference = false) {
  const { advance, expectedVnd } = evidence
  const participants = evidence.participants.map((person) => ({ ...person, receivedVnd: 0 }))
  const advancedAt = Date.parse(advance.occurredAt)
  const matched = []
  const needsReview = []
  const pending = []
  const unassigned = []
  const seen = new Set()
  let receivedVnd = 0
  const ambiguousReference =
    archivedReference ||
    Boolean(
      advance.reference &&
      transfers.some(
        (transfer) =>
          transfer.id !== advance.id &&
          transfer.amountVnd < 0 &&
          transfer.status === 'posted' &&
          transfer.reference === advance.reference &&
          Date.parse(transfer.occurredAt) <= asOf,
      ),
    )
  const ordered = [...transfers].sort(
    (left, right) =>
      Date.parse(left.occurredAt) - Date.parse(right.occurredAt) || left.id.localeCompare(right.id),
  )
  for (const transfer of ordered) {
    const receivedAt = Date.parse(transfer.occurredAt)
    if (
      !validAmount(transfer.amountVnd) ||
      !Number.isFinite(receivedAt) ||
      receivedAt < advancedAt ||
      receivedAt > asOf ||
      seen.has(transfer.id)
    )
      continue
    seen.add(transfer.id)
    const sameReference = Boolean(advance.reference && transfer.reference === advance.reference)
    const participant = participants.find((person) => person.id === transfer.senderId)
    const amountHint = participants.some((person) => person.expectedVnd === transfer.amountVnd)
    if (!sameReference && (transfer.reference || (!participant && !amountHint))) {
      if (evidence.kind === 'memo' && !transfer.reference && transfer.status === 'posted')
        unassigned.push({
          ...transfer,
          reason: 'Tiền vào trong thời gian theo dõi chưa gắn hồ sơ; chưa xác định là tiền hoàn',
        })
      continue
    }
    if (transfer.status === 'pending') {
      pending.push({ ...transfer, reason: reasons.pending_posting })
      continue
    }
    if (transfer.status !== 'posted') continue
    if (!sameReference) {
      needsReview.push({ ...transfer, reason: reasons.missing_reference })
      continue
    }
    if (ambiguousReference) {
      needsReview.push({ ...transfer, reason: reasons.ambiguous_reference })
      continue
    }
    if (participants.length && !participant) {
      needsReview.push({ ...transfer, reason: reasons.unknown_participant })
      continue
    }
    const nextReceived = receivedVnd + transfer.amountVnd
    const nextParticipant = (participant?.receivedVnd ?? 0) + transfer.amountVnd
    if (
      !Number.isSafeInteger(nextReceived) ||
      (expectedVnd !== null && nextReceived > expectedVnd) ||
      (participant?.expectedVnd != null && nextParticipant > participant.expectedVnd)
    ) {
      needsReview.push({ ...transfer, reason: reasons.amount_exceeds_remaining })
      continue
    }
    receivedVnd = nextReceived
    if (participant) participant.receivedVnd = nextParticipant
    matched.push({
      ...transfer,
      reason: participant ? reasons.matched_participant : reasons.matched_reference,
    })
  }
  return {
    participants,
    matched,
    needsReview,
    pending,
    unassigned,
    receivedVnd,
    remainingVnd: expectedVnd === null ? null : expectedVnd - receivedVnd,
  }
}
