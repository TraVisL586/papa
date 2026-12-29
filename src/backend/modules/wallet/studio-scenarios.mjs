import { createHash } from 'node:crypto'

export const studioScenarios = [
  {
    id: 'all-finance-ucs',
    label: 'Tất cả UC tài chính · bộ tổng hợp',
    description:
      'Một lần nạp gồm thiếu tiền trước lương, chi tăng, dịch vụ tăng giá, tiền pending, ứng nhóm, cọc và hóa đơn. Các ca âm đi kèm phải im lặng. Bật theo dõi dòng tiền để nhận thêm cảnh báo thiếu tiền.',
  },
  {
    id: 'before-salary',
    label: 'Thiếu tiền trước kỳ lương',
    description: 'Tiền nhà đến trước lương. Thử tăng số dư để so sánh.',
  },
  {
    id: 'spending-rise',
    label: 'Chi ăn uống tăng',
    description: 'So sánh hai tuần gần đây với bốn tuần trước.',
  },
  {
    id: 'subscription-rise',
    label: 'Dịch vụ tăng giá',
    description: 'Khoản thường thu 99.000 ₫, kỳ gần nhất thu 149.000 ₫.',
  },
  {
    id: 'group-advance',
    label: 'Ứng nhóm, tiền về cần đối soát',
    description:
      'Lịch sử có khoản ứng và tiền chuyển lại. Hệ thống tự rà; khi chưa có phần chia đã xác nhận, không tự đoán người nợ hoặc số còn thiếu.',
  },
  {
    id: 'pending',
    label: 'Tiền chờ về chưa dùng được',
    description: 'Chuyển đúng khoản pending sang đã ghi sổ để so sánh số dư.',
  },
  {
    id: 'insufficient',
    label: 'Chưa đủ căn cứ',
    description: 'Một khoản ứng cọc không đủ để tự đoán hạn hoàn hoặc người nợ.',
  },
  {
    id: 'rental-overdue',
    label: 'Hoàn cọc · đã tới hạn',
    description:
      'Cọc máy ảnh 500.000 ₫, có biên nhận, xác nhận trả đồ và hạn hoàn hôm qua. Mong đợi một tin hỏi hoàn cọc.',
  },
  {
    id: 'rental-not-due',
    label: 'Hoàn cọc · chưa tới hạn',
    description: 'Có đủ chứng từ nhưng hạn hoàn ngày mai. Mong đợi im lặng tới hạn.',
  },
  {
    id: 'rental-paid',
    label: 'Hoàn cọc · đã hoàn đủ',
    description:
      'Khoản hoàn 500.000 ₫ đã ghi sổ và khớp mã lượt thuê. Mong đợi không có tin đòi cọc.',
  },
  {
    id: 'rental-fee',
    label: 'Hoàn cọc · cọc trừ phí thuê',
    description:
      'Chứng từ xác nhận cọc trừ phí, không được hoàn. Mong đợi không tạo việc đòi tiền.',
  },
  {
    id: 'invoice-missing',
    label: 'Hoàn ứng · hóa đơn chưa nộp',
    description:
      'Taxi công tác 186.000 ₫, được phép hoàn, việc đã xong và bản kê xác nhận chưa nộp. Mong đợi tin và bản kê nháp.',
  },
  {
    id: 'invoice-submitted',
    label: 'Hoàn ứng · đã nộp hóa đơn',
    description: 'Bản kê ghi nhận đã nộp. Mong đợi không nhắc nộp lại.',
  },
  {
    id: 'invoice-reimbursed',
    label: 'Hoàn ứng · đã nhận tiền',
    description: 'Đã nộp và nhận hoàn ứng đúng mã. Mong đợi im lặng.',
  },
  {
    id: 'invoice-unknown',
    label: 'Hoàn ứng · thiếu bản kê',
    description:
      'Có hóa đơn nhưng thiếu nguồn đối chiếu trạng thái nộp. Không được nói hóa đơn chưa nộp.',
  },
  {
    id: 'invoice-ineligible',
    label: 'Hoàn ứng · chưa xác nhận quyền hoàn',
    description: 'Chưa xác nhận khoản được phép đề nghị hoàn. Mong đợi không nhắc nộp.',
  },
  {
    id: 'invoice-due-soon',
    label: 'Hoàn ứng · sắp tới hạn nộp',
    description:
      'Công tác chưa kết thúc nhưng chỉ còn dưới 24 giờ tới hạn nộp. Có quyền hoàn và bản kê xác nhận chưa nộp; mong đợi tin nhắc nộp.',
  },
  {
    id: 'invoice-not-due',
    label: 'Hoàn ứng · chưa tới mốc rà',
    description: 'Công tác chưa kết thúc, còn hơn 24 giờ tới hạn nộp. Mong đợi im lặng.',
  },
  {
    id: 'group-paid-history',
    label: 'Ứng nhóm · đã nhận đủ',
    description:
      'Có xác nhận chia phần Minh/An và khoản chuyển lại đủ theo từng người, đúng mã. Mong đợi không có tin nhắc thu.',
  },
  {
    id: 'group-confirmed',
    label: 'Ứng nhóm · có phần chia xác nhận',
    description:
      'Ứng 600.000 ₫, Có bản chia mẫu Minh/An mỗi người 200.000 ₫; chỉ dùng phần chia sau khi bạn xác nhận. Minh đã trả, khoản trùng tiền thiếu mã chưa tính; mong đợi còn thiếu 200.000 ₫.',
  },
]
export const vietnamDay = (now) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(now)
const shift = (day, days) =>
  new Date(Date.parse(day + 'T12:00:00+07:00') + days * 86400000).toISOString().slice(0, 10)
const month = (day, months) => {
  const d = new Date(day + 'T12:00:00Z'),
    date = d.getUTCDate()
  d.setUTCDate(1)
  d.setUTCMonth(d.getUTCMonth() + months)
  d.setUTCDate(
    Math.min(date, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()),
  )
  return d.toISOString().slice(0, 10)
}
export function studioScenario(id, anchorDate) {
  if (!studioScenarios.some((item) => item.id === id)) return null
  if (id === 'all-finance-ucs') {
    const base = studioScenario('spending-rise', anchorDate)
    const extras = [
      'rental-overdue',
      'rental-not-due',
      'rental-paid',
      'rental-fee',
      'invoice-missing',
      'invoice-submitted',
      'invoice-reimbursed',
      'invoice-unknown',
      'invoice-ineligible',
      'invoice-due-soon',
      'invoice-not-due',
      'group-advance',
      'group-paid-history',
      'insufficient',
    ].map((item) => studioScenario(item, anchorDate))
    // One history, plus the UC-specific source rows; no duplicated six-month histories.
    const entries = [
      ...base.entries,
      ...extras.flatMap((sample) =>
        sample.entries.filter(
          (row) =>
            row.memo !== 'Chi tiêu sinh hoạt' &&
            row.memo !== 'Tiền thuê nhà' &&
            row.memo !== 'Lương',
        ),
      ),
    ]
    const service = studioScenario('subscription-rise', anchorDate)
    entries.push(...service.entries.filter((row) => row.label === 'Dịch vụ nhạc Mẫu'))
    const pending = studioScenario('pending', anchorDate)
    entries.push(...pending.entries.filter((row) => row.status === 'pending'))
    const total = entries
      .filter((row) => row.status === 'posted')
      .reduce((sum, row) => sum + row.amountVnd, 0)
    return {
      ...base,
      scenarioId: id,
      entries,
      documents: extras.flatMap((sample) => sample.documents),
      openingBalanceVnd: 700000 - total,
    }
  }
  const entries = []
  const documents = []
  const seed = createHash('sha256').update(id).digest('hex').slice(0, 12)
  const add = (date, label, amountVnd, memo = '', status = 'posted', reference = null) =>
    entries.push({
      id: 'studio:seed:' + seed + ':' + entries.length,
      label,
      amountVnd,
      occurredAt: date + 'T08:00:00+07:00',
      status,
      memo: memo || null,
      senderId: label,
      reference,
    })
  // Fixed pseudo-random variation, generated from relative days. No expected answer is stored in the wallet.
  for (let i = 180; i > 0; i--) {
    const d = shift(anchorDate, -i)
    const spending =
      id === 'spending-rise' && i <= 42 ? (i <= 14 ? 70000 : 25000) : 160000 + ((i * 7919) % 60000)
    add(d, 'Ăn uống và sinh hoạt', -spending, 'Chi tiêu sinh hoạt')
  }
  for (let m = 5; m >= 0; m--) {
    add(month(shift(anchorDate, 1), -m - 1), 'Chủ nhà', -1000000, 'Tiền thuê nhà')
    add(month(shift(anchorDate, 7), -m - 1), 'Công ty Mẫu', 6000000, 'Lương')
    if (id === 'subscription-rise')
      add(
        month(shift(anchorDate, 2), -m - 1),
        'Dịch vụ nhạc Mẫu',
        m ? -99000 : -149000,
        'Gói nghe nhạc',
      )
  }
  let target = id === 'before-salary' ? 700000 : 2000000
  const bills = {
    electricity: { amountVnd: 0, dueDate: anchorDate, paid: true },
    water: { amountVnd: 0, dueDate: anchorDate, paid: true },
  }
  if (id === 'pending') {
    target = 200000
    add(anchorDate, 'Khoản chờ hoàn', 500000, 'Đang xử lý', 'pending')
    bills.electricity = { amountVnd: 400000, dueDate: shift(anchorDate, 1), paid: false }
  }
  if (id === 'group-advance' || id === 'group-confirmed') {
    add(shift(anchorDate, -3), 'Bữa ăn nhóm', -600000, 'Ứng tiền ăn nhóm', 'posted', 'NHOM-' + seed)
    add(shift(anchorDate, -2), 'Minh', 200000, 'Trả lại tiền ăn', 'posted', 'NHOM-' + seed)
    add(shift(anchorDate, -1), 'Khoản về chưa rõ', 200000, 'Chuyển lại')
    if (id === 'group-confirmed') {
      // Sender IDs are explicit source fields, not inferred from amounts.
      entries.at(-2).senderId = 'minh'
      documents.push({
        id: 'doc:' + seed,
        kind: 'group',
        source: 'simulated',
        label: 'Xác nhận chia tiền bữa ăn',
        advanceId: entries.at(-3).id,
        amountVnd: 600000,
        reference: 'NHOM-' + seed,
        confirmationId: 'CHIA-' + seed,
        participants: [
          { id: 'minh', label: 'Minh', expectedVnd: 200000 },
          { id: 'an', label: 'An', expectedVnd: 200000 },
        ],
      })
    }
  }
  if (id === 'insufficient') {
    entries.splice(0)
    add(shift(anchorDate, -3), 'Chưa rõ đối tác', -200000, 'ứng cọc trả trước đồ')
  }
  if (id.startsWith('rental-') || id.startsWith('invoice-')) {
    entries.splice(0)
    const rental = id.startsWith('rental-'),
      reference = (rental ? 'THUE-' : 'CT-') + seed
    const amountVnd = rental ? 500000 : 186000
    add(
      shift(anchorDate, -5),
      rental ? 'Tiệm máy ảnh Mẫu' : 'Taxi Mẫu',
      -amountVnd,
      rental ? 'Cọc thuê máy ảnh' : 'Taxi chuyến công tác Đà Nẵng',
      'posted',
      reference,
    )
    const common = {
      id: 'doc:' + seed,
      advanceId: entries[0].id,
      reference,
      amountVnd,
      source: 'simulated',
      label: rental ? 'Biên nhận thuê máy ảnh + xác nhận trả đồ' : 'Hóa đơn taxi + bản kê công tác',
    }
    if (rental)
      documents.push({
        ...common,
        kind: 'rental',
        refundable: id !== 'rental-fee',
        deductedAsFee: id === 'rental-fee',
        receiptId: 'BN-' + seed,
        returnConfirmationId: 'TRA-' + seed,
        returnedAt: shift(anchorDate, -2) + 'T08:00:00+07:00',
        dueAt: shift(anchorDate, id === 'rental-not-due' ? 1 : -1) + 'T08:00:00+07:00',
      })
    else
      documents.push({
        ...common,
        kind: 'invoice',
        eligible: id === 'invoice-ineligible' ? null : true,
        invoiceId: 'HD-' + seed,
        workLabel: 'Công tác Đà Nẵng',
        completedAt:
          shift(anchorDate, id === 'invoice-due-soon' || id === 'invoice-not-due' ? 3 : -1) +
          'T17:00:00+07:00',
        dueAt: shift(anchorDate, id === 'invoice-not-due' ? 4 : 1) + 'T08:00:00+07:00',
        statementId: id === 'invoice-unknown' ? null : 'BK-' + seed,
        submissionStatus:
          id === 'invoice-unknown'
            ? 'unknown'
            : id === 'invoice-submitted'
              ? 'submitted'
              : id === 'invoice-reimbursed'
                ? 'reimbursed'
                : 'not_submitted',
      })
    if (id === 'rental-paid' || id === 'invoice-reimbursed')
      add(
        shift(anchorDate, -1),
        rental ? 'Tiệm máy ảnh Mẫu' : 'Công ty Mẫu',
        amountVnd,
        rental ? 'Hoàn cọc theo biên nhận' : 'Hoàn ứng công tác',
        'posted',
        reference,
      )
  }
  if (id === 'group-paid-history') {
    entries.splice(0)
    add(
      shift(anchorDate, -3),
      'Bữa ăn nhóm',
      -600000,
      'Ứng tiền ăn nhóm',
      'posted',
      'NHOM-DU-' + seed,
    )
    for (const person of ['minh', 'an']) {
      add(
        shift(anchorDate, -1),
        person === 'minh' ? 'Minh' : 'An',
        200000,
        'Trả phần đã xác nhận',
        'posted',
        'NHOM-DU-' + seed,
      )
      entries.at(-1).senderId = person
    }
    documents.push({
      id: 'doc:' + seed,
      kind: 'group',
      source: 'simulated',
      label: 'Xác nhận chia tiền bữa ăn đã trả đủ',
      advanceId: entries[0].id,
      amountVnd: 600000,
      reference: 'NHOM-DU-' + seed,
      confirmationId: 'CHIA-' + seed,
      participants: [
        { id: 'minh', label: 'Minh', expectedVnd: 200000 },
        { id: 'an', label: 'An', expectedVnd: 200000 },
      ],
    })
  }
  const net = entries
    .filter((row) => row.status === 'posted')
    .reduce((sum, row) => sum + row.amountVnd, 0)
  return {
    scenarioId: id,
    anchorDate,
    openingBalanceVnd: target - net,
    entries,
    documents,
    bills,
    decisions: {},
  }
}
