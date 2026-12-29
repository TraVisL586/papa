import type { WalletEntry } from './ledger'

/** TSV from Excel or RFC-style quoted CSV; cells are data, never evaluated as formulas. */
export function parseSheet(text: string): string[][] {
  // Detect delimiters only outside quoted fields in the first logical record.
  let inQuotes = false,
    hasTab = false
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') {
      if (inQuotes && text[i + 1] === '"') i++
      else inQuotes = !inQuotes
    } else if (!inQuotes) {
      if (text[i] === '\n' || text[i] === '\r') break
      if (text[i] === '\t') hasTab = true
    }
  }
  const separator = hasTab ? '\t' : ','
  const rows: string[][] = [],
    row: string[] = []
  let cell = '',
    quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"'
        i++
      } else quoted = !quoted
    } else if (!quoted && (c === separator || c === '\n' || c === '\r')) {
      row.push(cell)
      cell = ''
      if (c !== separator) {
        if (c === '\r' && text[i + 1] === '\n') i++
        if (row.some((value) => value !== '')) rows.push([...row])
        row.length = 0
      }
    } else cell += c
  }
  if (quoted) throw new Error('Có ô CSV chưa đóng dấu ngoặc kép.')
  row.push(cell)
  if (row.some((value) => value !== '')) rows.push(row)
  return rows
}
export const columns = [
  'Ngày',
  'Người / đơn vị',
  'Tiền vào',
  'Tiền ra',
  'Ghi chú',
  'Trạng thái',
  'Tham chiếu',
]
export const entryDate = (row: WalletEntry) =>
  Number.isFinite(Date.parse(row.occurredAt))
    ? new Date(Date.parse(row.occurredAt) + 7 * 3600000).toISOString().slice(0, 10)
    : ''
export function cells(row: WalletEntry) {
  return [
    entryDate(row),
    row.label,
    row.amountVnd > 0 ? String(row.amountVnd) : '',
    row.amountVnd < 0 ? String(-row.amountVnd) : '',
    row.memo ?? '',
    row.status === 'pending' ? 'pending' : 'posted',
    row.reference ?? '',
  ]
}
export function fromCells(
  values: string[],
  id = 'studio:manual:' + crypto.randomUUID(),
): WalletEntry {
  const [date, label, income = '', expense = '', memo = '', rawStatus = 'posted', reference = ''] =
    values
  const number = (value: string) => {
    const cleaned = value.replaceAll(/[ ₫đ]/g, '')
    if (cleaned === '') return 0
    if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(cleaned)) return NaN
    return Number(cleaned.replaceAll('.', ''))
  }
  const incoming = number(income),
    outgoing = number(expense)
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    !label?.trim() ||
    !Number.isSafeInteger(incoming) ||
    !Number.isSafeInteger(outgoing) ||
    incoming < 0 ||
    outgoing < 0 ||
    Boolean(incoming) === Boolean(outgoing)
  ) {
    throw new Error(
      'Dòng cần ngày YYYY-MM-DD, người/đơn vị và đúng một cột tiền vào hoặc tiền ra lớn hơn 0.',
    )
  }
  if (!['posted', 'pending', 'Đã ghi sổ', 'Chờ ghi sổ'].includes(rawStatus))
    throw new Error('Trạng thái dùng posted hoặc pending.')
  return {
    id,
    label: label.trim(),
    senderId: label.trim(),
    occurredAt: date + 'T08:00:00+07:00',
    amountVnd: incoming - outgoing,
    status: ['pending', 'Chờ ghi sổ'].includes(rawStatus) ? 'pending' : 'posted',
    memo: memo || null,
    reference: reference || null,
  }
}
export function downloadSheet(rows: WalletEntry[]) {
  const escape = (value: string) =>
    '"' + (/^[=+@-]/.test(value) ? "'" : '') + value.replaceAll('"', '""') + '"'
  const csv =
    '\uFEFF' + [columns, ...rows.map(cells)].map((row) => row.map(escape).join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'papa-giao-dich-thu.csv'
  a.click()
  URL.revokeObjectURL(url)
}
