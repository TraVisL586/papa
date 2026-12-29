import { GenerativeWidgetSchema } from '../../../shared/generative-ui.ts'

const text = (value, max = 160) => String(value ?? '').slice(0, max)
const transaction = (row) => ({
  id: row.id,
  amountVnd: row.amountVnd,
  occurredAt: row.occurredAt,
  senderLabel: row.label ?? row.senderId ?? null,
  reference: row.reference ?? null,
  memo: row.memo ?? null,
  status: row.status ?? 'posted',
  reason: text(row.reason, 240),
})
export function repaymentWidget(record) {
  if (!record?.advance) return null
  const needsReview = [...(record.needsReview ?? []), ...(record.unassigned ?? [])]
  const inactive = ['settled', 'archived'].includes(record.status)
  const full = record.remainingVnd === 0
  const invalid = record.detection && record.detection.state !== 'verified'
  const endpoint = '/api/repayments/' + record.id + '/decision'
  const action = (name, label) => ({
    id: 'repayment-' + name,
    kind: 'api',
    label,
    variant: name === 'settled' ? 'primary' : 'secondary',
    disabled: Boolean(inactive || invalid || (full && name !== 'settled')),
    ...(inactive || invalid || (full && name !== 'settled')
      ? {
          disabledReason: invalid
            ? 'Hồ sơ đang kiểm lại căn cứ.'
            : inactive
              ? 'Hồ sơ đã được xử lý.'
              : 'Sổ đã đối soát đủ; không cần nhắc thu thêm.',
          guardCode: invalid ? 'SOURCE_UNAVAILABLE' : 'ALREADY_COMPLETED',
        }
      : {}),
    request: {
      method: 'POST',
      endpoint,
      body: { revision: record.revision, action: name },
      versionField: 'revision',
      expectedVersion: record.revision,
      sessionBound: true,
    },
    ...(name === 'settled'
      ? {
          confirmPrompt: {
            title: record.kind === 'invoice' ? 'Xác nhận đã nộp' : 'Xác nhận đã nhận đủ',
            body: 'Mình sẽ ghi nhận lựa chọn của bạn và dừng lời nhắc cho hồ sơ này.',
            confirmLabel: 'Xác nhận',
            cancelLabel: 'Quay lại',
          },
        }
      : {}),
    onSuccess: { kind: 'replace_widget', successMessage: 'Đã cập nhật hồ sơ.' },
    onConflict: 'reload_widget',
  })
  const path = '/tai-chinh/doi-soat/' + record.id
  const widget = {
    id: 'repayment:' + record.id,
    type: 'finance.repayment_card',
    domain: 'finance',
    source: 'simulated',
    version: record.revision,
    title: invalid
      ? 'Khoản đang kiểm lại'
      : record.kind === 'invoice'
        ? 'Hóa đơn cần xem lại'
        : 'Khoản ứng cần xem lại',
    caseRef: { caseKind: 'repayment', caseId: record.id, path },
    data: {
      caseId: record.id,
      kind: record.kind,
      status: record.status,
      currency: 'VND',
      advance: {
        label: text(record.advance.label),
        amountVnd: record.advance.amountVnd,
        occurredAt: record.advance.occurredAt,
        memo: record.advance.memo ?? null,
        reference: record.advance.reference ?? null,
      },
      ownShareVnd:
        record.expectedVnd == null
          ? null
          : Math.max(0, record.advance.amountVnd - record.expectedVnd),
      expectedVnd: record.expectedVnd,
      receivedVnd: record.receivedVnd,
      remainingVnd: record.remainingVnd,
      dueAt: record.dueAt ?? null,
      reviewReason: text(
        record.reviewReason || 'Kết quả đối soát từ lịch sử và nguồn đã cấp quyền.',
        240,
      ),
      participants: (record.participants ?? []).slice(0, 12).map((person) => ({
        label: text(person.label, 120),
        expectedVnd: person.expectedVnd,
        receivedVnd: person.receivedVnd,
        remainingVnd:
          person.expectedVnd == null ? null : Math.max(0, person.expectedVnd - person.receivedVnd),
        status:
          person.expectedVnd == null
            ? 'unknown'
            : person.receivedVnd >= person.expectedVnd
              ? 'settled'
              : person.receivedVnd > 0
                ? 'partial'
                : 'unpaid',
      })),
      matchedTransactions: (record.matched ?? []).slice(0, 12).map(transaction),
      needsReviewTransactions: needsReview.slice(0, 12).map(transaction),
      pendingTransactionsCount: record.counts?.pending ?? record.pending?.length ?? 0,
      pendingTransactions: (record.pending ?? []).slice(0, 12).map(transaction),
      transactionCounts: {
        matched: record.counts?.matched ?? record.matched?.length ?? 0,
        needsReview: needsReview.length,
        pending: record.counts?.pending ?? record.pending?.length ?? 0,
      },
      ...(record.detection ? { detection: { state: record.detection.state } } : {}),
      documents: (record.documents ?? []).slice(0, 12).map((doc) => ({
        label: text(doc.label),
        kind: doc.kind,
        dueAt: doc.dueAt ?? null,
        ...Object.fromEntries(
          [
            'invoiceId',
            'statementId',
            'submissionStatus',
            'receiptId',
            'returnConfirmationId',
            'confirmationId',
            'eligible',
            'refundable',
            'deductedAsFee',
            'returnedAt',
            'completedAt',
            'workLabel',
            'amountVnd',
          ]
            .filter((key) => doc[key] !== undefined)
            .map((key) => [key, doc[key]]),
        ),
      })),
      messageDraft: record.draft ? text(record.draft, 600) : null,
    },
    hitlActions: [
      action('settled', record.kind === 'invoice' ? 'Đã nộp' : 'Đã nhận đủ'),
      action(
        'missing',
        record.kind === 'invoice'
          ? 'Gom hóa đơn'
          : record.kind === 'rental'
            ? 'Soạn tin hỏi'
            : 'Còn thiếu',
      ),
      action('later', 'Nhắc sau'),
      {
        id: 'repayment-detail',
        kind: 'navigate',
        label: 'Xem giao dịch liên quan',
        variant: 'ghost',
        href: path,
        external: false,
      },
    ],
  }
  const parsed = GenerativeWidgetSchema.safeParse(widget)
  return parsed.success ? parsed.data : null
}
