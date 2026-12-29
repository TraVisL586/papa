import { z } from 'zod'

const stamp = z.string().datetime({ offset: true }).nullable()
const common = {
  id: z.string().regex(/^doc:[\w:-]{1,100}$/),
  advanceId: z.string().regex(/^studio:[\w.:-]{1,110}$/),
  label: z.string().trim().min(1).max(160),
  reference: z.string().trim().min(1).max(100),
  amountVnd: z.number().int().safe().positive(),
  source: z.literal('simulated'),
}
export const studioDocument = z.discriminatedUnion('kind', [
  z
    .object({
      ...common,
      kind: z.literal('group'),
      confirmedByUser: z.boolean().optional(),
      confirmationId: z.string().min(1).max(100),
      participants: z
        .array(
          z
            .object({
              id: z.string().min(1).max(100),
              label: z.string().min(1).max(100),
              expectedVnd: z.number().int().safe().positive(),
            })
            .strict(),
        )
        .min(1)
        .max(20),
    })
    .strict(),
  z
    .object({
      ...common,
      kind: z.literal('rental'),
      refundable: z.boolean().nullable(),
      returnedAt: stamp,
      dueAt: stamp,
      deductedAsFee: z.boolean(),
      receiptId: z.string().max(100),
      returnConfirmationId: z.string().max(100).nullable(),
    })
    .strict(),
  z
    .object({
      ...common,
      kind: z.literal('invoice'),
      eligible: z.boolean().nullable(),
      completedAt: stamp,
      dueAt: stamp,
      submissionStatus: z.enum(['not_submitted', 'submitted', 'reimbursed', 'unknown']),
      statementId: z.string().max(100).nullable(),
      invoiceId: z.string().max(100),
      workLabel: z.string().max(160),
    })
    .strict(),
])

/** Derive candidates from permitted mock source facts, never from the scenario's name. */
export function documentedCandidate(document, transfer, now) {
  if (
    !transfer ||
    transfer.status !== 'posted' ||
    transfer.amountVnd >= 0 ||
    Date.parse(transfer.occurredAt) > now ||
    transfer.reference !== document.reference ||
    -transfer.amountVnd !== document.amountVnd
  )
    return null
  const rental = document.kind === 'rental'
  if (document.kind === 'group') {
    if (document.confirmedByUser !== true) return null
    const expectedVnd = document.participants.reduce((sum, person) => sum + person.expectedVnd, 0)
    if (!Number.isSafeInteger(expectedVnd) || expectedVnd > document.amountVnd) return null
    return {
      evidence: {
        kind: 'group',
        documents: [document],
        participants: document.participants,
        advance: {
          id: transfer.id,
          label: transfer.label,
          amountVnd: -transfer.amountVnd,
          occurredAt: transfer.occurredAt,
          memo: transfer.memo,
          reference: transfer.reference,
        },
        expectedVnd,
        dueAt: null,
        reviewReason: 'Rà sau 72 giờ; phần chia theo xác nhận ' + document.confirmationId,
      },
      reviewAt: new Date(Date.parse(transfer.occurredAt) + 72 * 3600000),
    }
  }
  if (
    rental &&
    (document.refundable !== true ||
      document.deductedAsFee ||
      !document.returnedAt ||
      !document.returnConfirmationId ||
      !document.receiptId ||
      !document.dueAt ||
      Date.parse(document.returnedAt) > now ||
      Date.parse(document.dueAt) < Date.parse(document.returnedAt))
  )
    return null
  const completed = document.completedAt ? Date.parse(document.completedAt) : Infinity
  const nearDeadline = document.dueAt ? Date.parse(document.dueAt) - 24 * 3600000 : Infinity
  if (
    !rental &&
    (document.eligible !== true ||
      !document.invoiceId ||
      !document.statementId ||
      document.submissionStatus !== 'not_submitted' ||
      Math.min(completed, nearDeadline) > now)
  )
    return null
  return {
    evidence: {
      kind: document.kind,
      documents: [document],
      participants: [],
      advance: {
        id: transfer.id,
        label: transfer.label,
        amountVnd: -transfer.amountVnd,
        occurredAt: transfer.occurredAt,
        memo: transfer.memo,
        reference: transfer.reference,
      },
      expectedVnd: document.amountVnd,
      dueAt: document.dueAt,
      reviewReason: rental
        ? 'Đã có biên nhận cọc, xác nhận trả đồ và hạn hoàn theo chứng từ'
        : (completed <= now
            ? 'Công việc đã kết thúc'
            : 'Tới cửa sổ rà 24 giờ trước hạn nộp theo chứng từ') +
          ', được phép hoàn và bản kê xác nhận hóa đơn chưa nộp',
    },
    reviewAt: new Date(rental ? document.dueAt : Math.min(completed, nearDeadline)),
  }
}

/** Unconfirmed sample shares cannot name a debtor, including in already-created history cases. */
export function historyRepaymentEvidence(evidence) {
  if (
    evidence.kind !== 'group' ||
    evidence.documents?.some((doc) => doc.kind === 'group' && doc.confirmedByUser === true)
  )
    return evidence
  return {
    ...evidence,
    kind: 'memo',
    participants: [],
    expectedVnd: null,
    dueAt: null,
    documents: [],
    reviewReason: 'Rà sau 72 giờ kể từ giao dịch; chưa có phần chia được người dùng xác nhận',
  }
}
