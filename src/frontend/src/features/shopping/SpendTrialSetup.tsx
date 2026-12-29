import { z } from 'zod'
import { post } from '../../shared/http'

const spendTrialSchema = z.object({
  cartRevision: z.number().int().nonnegative(),
  brownieQuantity: z.number().int().positive(),
  balanceVnd: z.number().int().nonnegative(),
  cartTotal: z.number().int().nonnegative(),
  billVnd: z.number().int().nonnegative(),
  dueDate: z.string().date(),
})

export type SpendTrial = z.infer<typeof spendTrialSchema>

export const spendTrialStorageKey = (accountId: string) => 'papa-demo-spend-trial:' + accountId

export function readStoredSpendTrial(accountId?: string): SpendTrial | undefined {
  if (!accountId) return undefined
  try {
    const raw = sessionStorage.getItem(spendTrialStorageKey(accountId))
    if (!raw) return undefined
    const parsed = spendTrialSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

export function writeStoredSpendTrial(accountId: string | undefined, trial: SpendTrial) {
  if (!accountId) return
  try {
    sessionStorage.setItem(spendTrialStorageKey(accountId), JSON.stringify(trial))
  } catch {
    /* Ignore storage quota limits. */
  }
}

export async function loadSpendTrial(revision: number): Promise<SpendTrial> {
  const response = await fetch('/api/demo/scenarios/proactive-triage', post({ revision }))
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const problem = z.object({ error: z.string() }).safeParse(payload)
    throw new Error(problem.success ? problem.data.error : 'Chưa nạp được kịch bản kiểm chi.')
  }
  const result = spendTrialSchema.safeParse(payload)
  if (!result.success) throw new Error('Kịch bản kiểm chi trả về dữ liệu chưa hợp lệ.')
  return result.data
}

const money = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' })
const calendarDate = new Intl.DateTimeFormat('vi-VN', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'UTC',
})

export function SpendTrialSetup({
  trial,
  disabled,
  onLoad,
}: {
  trial?: SpendTrial
  disabled: boolean
  onLoad: () => void
}) {
  return (
    <section className="shopping-artifact" aria-label="Kịch bản kiểm chi">
      {trial ? (
        <p role="status" data-demo-spend-trial>
          Ví thử có <strong>{money.format(trial.balanceVnd)}</strong>. Giỏ đang thử có giá{' '}
          {money.format(trial.cartTotal)}. Tiền điện {money.format(trial.billVnd)} đến hạn ngày{' '}
          {calendarDate.format(new Date(trial.dueDate))}. Tăng thêm một gói brownie để xem PAPA nhắc
          trong chat.
        </p>
      ) : (
        <>
          <p>
            Kịch bản đổi số dư và hóa đơn trong ví thử. Sau đó, bạn có thể thêm một gói brownie để
            thử cảnh báo tiền điện.
          </p>
          <button
            className="secondary"
            type="button"
            data-demo-spend-seed
            disabled={disabled}
            onClick={onLoad}
          >
            Nạp số dư và hóa đơn mẫu
          </button>
        </>
      )}
    </section>
  )
}
