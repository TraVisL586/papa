import { z } from 'zod'

export const hour = 60 * 60 * 1000
const reviewReason = 'Rà sau 72 giờ kể từ giao dịch vì chưa có hạn xác nhận'

export const demoInput = z
  .object({
    scenario: z.enum(['group', 'group-paid', 'memo', 'rental']).default('group'),
    elapsedHours: z.number().int().min(0).max(168).default(0),
    expectedVnd: z.number().int().nonnegative().max(600000).nullable().optional(),
    dueAt: z
      .string()
      .datetime({ offset: true })
      .refine((value) => Number.isFinite(Date.parse(value)))
      .nullable()
      .optional(),
    reset: z.boolean().default(false),
  })
  .strict()

export function makeDemo(id, config, now) {
  const { scenario, elapsedHours } = config
  const occurredAt = new Date(now - elapsedHours * hour)
  const receivedAt = new Date(occurredAt.valueOf() + Math.min(elapsedHours * hour, 20 * 60 * 1000))
  const group = scenario === 'group' || scenario === 'group-paid'
  const rental = scenario === 'rental'
  const reference = group ? 'NHOM-' + id : rental ? 'COC-' + id : null
  const defaultTotal = group ? 400000 : rental ? 300000 : null
  const expectedVnd = config.expectedVnd === undefined ? defaultTotal : config.expectedVnd
  const dueAt =
    config.dueAt === undefined
      ? rental
        ? new Date(+occurredAt + 24 * hour).toISOString()
        : null
      : config.dueAt
  const advance = {
    id: 'fixture:' + id + ':advance',
    label: group ? 'Ứng tiền bữa ăn nhóm' : rental ? 'Ứng cọc thuê đồ' : 'Chuyển khoản trước',
    amountVnd: group ? 600000 : rental ? 300000 : 200000,
    occurredAt: occurredAt.toISOString(),
    reference,
    memo: group ? 'Trả trước tiền ăn nhóm' : rental ? 'Ứng cọc thuê đồ' : 'Ứng cọc',
  }
  const firstShare = expectedVnd === null ? null : Math.floor(expectedVnd / 2)
  const participants = group
    ? [
        { id: 'minh', label: 'Minh', expectedVnd: firstShare },
        {
          id: 'an',
          label: 'An',
          expectedVnd: expectedVnd === null ? null : expectedVnd - firstShare,
        },
      ]
    : []
  const outgoing = { ...advance, amountVnd: -advance.amountVnd, status: 'posted', senderId: null }
  const incomingBase = {
    amountVnd: 200000,
    occurredAt: receivedAt.toISOString(),
    status: 'posted',
    memo: null,
  }
  const transfers = [outgoing]
  if (scenario === 'group-paid') {
    for (const { id: senderId, label, expectedVnd: amountVnd } of participants) {
      if (amountVnd > 0)
        transfers.push({
          ...incomingBase,
          amountVnd,
          id: 'fixture:' + id + ':' + senderId,
          label: label + ' chuyển lại',
          reference,
          senderId,
        })
    }
  } else if (group) {
    transfers.push({
      ...incomingBase,
      id: 'fixture:' + id + ':minh',
      label: 'Minh chuyển lại',
      reference,
      senderId: 'minh',
    })
    transfers.push({
      ...incomingBase,
      id: 'fixture:' + id + ':no-reference',
      label: 'Khoản về thiếu tham chiếu',
      reference: null,
      senderId: null,
    })
  }
  return {
    evidence: {
      kind: group ? 'group' : rental ? 'rental' : 'memo',
      advance,
      participants,
      expectedVnd,
      dueAt,
      reviewReason: dueAt
        ? rental
          ? 'Mốc trả đồ đã xác nhận trong kịch bản'
          : 'Rà theo hạn đã xác nhận'
        : reviewReason,
    },
    reviewAt: dueAt ? new Date(dueAt) : new Date(+occurredAt + 72 * hour),
    transfers,
  }
}

export function memoCandidate(transfer, now) {
  if (
    transfer.status !== 'posted' ||
    transfer.amountVnd >= 0 ||
    Date.parse(transfer.occurredAt) > now ||
    !/(?:^|\b)(?:ung\s+coc|tra\s+truoc|tra\s+gium|thanh\s+toan\s+ho)\b/.test(
      (transfer.memo ?? '')
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .toLowerCase(),
    )
  )
    return null
  const { id, label, amountVnd, occurredAt, memo, reference } = transfer
  return {
    evidence: {
      kind: 'memo',
      advance: { id, label, amountVnd: -amountVnd, occurredAt, memo, reference },
      participants: [],
      expectedVnd: null,
      dueAt: null,
      reviewReason,
    },
    reviewAt: new Date(Date.parse(occurredAt) + 72 * hour),
  }
}
