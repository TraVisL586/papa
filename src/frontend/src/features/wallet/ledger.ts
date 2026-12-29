export type EntryStatus = 'posted' | 'pending'
export type WalletEntry = {
  id: string
  label: string
  amountVnd: number
  occurredAt: string
  status?: EntryStatus
  reference?: string | null
  senderId?: string | null
  memo?: string | null
}

export const vnd = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' })
export const datetime = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
})
export const monthKey = new Intl.DateTimeFormat('vi-VN', {
  month: 'numeric',
  year: 'numeric',
  timeZone: 'Asia/Ho_Chi_Minh',
})
export const vietnamLocalTime = () =>
  new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 19)

export function monthlyFlow(entries: WalletEntry[], month: string) {
  let income = 0n
  let expense = 0n
  for (const entry of entries) {
    if (entry.status !== 'posted' || monthKey.format(Date.parse(entry.occurredAt)) !== month)
      continue
    if (entry.amountVnd > 0) income += BigInt(entry.amountVnd)
    else expense -= BigInt(entry.amountVnd)
  }
  return { income, expense }
}
