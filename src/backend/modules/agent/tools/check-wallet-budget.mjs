import { z } from 'zod'
import { readWallet } from '../../wallet/routes.mjs'
import { forecastCashflow } from '../../wallet/forecast.mjs'
import { financeClock } from '../../wallet/history-analysis.mjs'

export const checkWalletBudgetInputSchema = z
  .object({
    pool: z.unknown().nullable().optional(),
    ownerId: z.string().min(1).nullable().optional(),
    wallet: z.unknown().optional(),
    itemCostVnd: z.number().finite().nonnegative().nullable().default(null),
    feeVnd: z.number().finite().nonnegative().default(0),
    budgetCapVnd: z.number().finite().nonnegative().nullable().default(null),
    now: z.instanceof(Date).optional(),
    includeRecurring: z.boolean().default(false),
    forecast: z.unknown().optional(),
  })
  .passthrough()

const VIETNAM_TZ = 'Asia/Ho_Chi_Minh'

const vietnamDate = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: VIETNAM_TZ,
})

function formatVnd(amount) {
  return `${new Intl.NumberFormat('vi-VN').format(amount)} ₫`
}

const ISO_OFFSET_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

function safeIso(value, fallback = new Date().toISOString()) {
  if (value instanceof Date) {
    const ms = value.getTime()
    return Number.isFinite(ms) ? value.toISOString() : fallback
  }
  if (typeof value !== 'string' || !value.trim()) return fallback
  const trimmed = value.trim()
  const ms = Date.parse(trimmed)
  if (!Number.isFinite(ms)) return fallback
  return ISO_OFFSET_RE.test(trimmed) ? trimmed : new Date(ms).toISOString()
}

function sanitizeIdPart(raw) {
  const cleaned = String(raw ?? '')
    .replace(/[^A-Za-z0-9_:-]/g, '_')
    .slice(0, 48)
  return cleaned || 'item'
}

export function computeAvailableWalletVnd(wallet, now = new Date()) {
  if (
    !wallet ||
    wallet.balanceVnd === null ||
    wallet.balanceVnd === undefined ||
    !Number.isFinite(wallet.balanceVnd)
  ) {
    return { balanceVnd: null, bills7dVnd: 0, availableVnd: null, unknownBills: false }
  }
  const todayStr = vietnamDate.format(now)
  const sevenDaysStr = vietnamDate.format(new Date(now.getTime() + 7 * 86_400_000))
  let bills7dVnd = 0
  let unknownBills = false

  for (const bill of wallet.bills ?? []) {
    if (bill?.paid) continue
    if (bill?.dueDate && bill.dueDate > sevenDaysStr) continue
    if (!bill?.dueDate && bill?.amountVnd == null) continue
    if (bill?.dueDate && bill.dueDate >= todayStr && bill.dueDate <= sevenDaysStr) {
      if (typeof bill.amountVnd === 'number' && Number.isFinite(bill.amountVnd)) {
        bills7dVnd += bill.amountVnd
      } else {
        unknownBills = true
      }
    } else if (bill?.dueDate && bill.dueDate < todayStr) {
      if (typeof bill.amountVnd === 'number' && Number.isFinite(bill.amountVnd)) {
        bills7dVnd += bill.amountVnd
      } else {
        unknownBills = true
      }
    }
  }

  return {
    balanceVnd: Math.trunc(wallet.balanceVnd),
    bills7dVnd: Math.trunc(bills7dVnd),
    availableVnd: Math.trunc(wallet.balanceVnd - bills7dVnd),
    unknownBills,
  }
}

export function evaluateBudgetFromWallet({
  wallet,
  itemCostVnd = null,
  feeVnd = 0,
  budgetCapVnd = null,
  now = new Date(),
}) {
  const walletCheck = computeAvailableWalletVnd(wallet, now)
  const cleanFee =
    typeof feeVnd === 'number' && Number.isFinite(feeVnd) && feeVnd >= 0 ? Math.trunc(feeVnd) : 0
  const cleanCost =
    typeof itemCostVnd === 'number' && Number.isFinite(itemCostVnd) && itemCostVnd >= 0
      ? Math.trunc(itemCostVnd)
      : null
  const cleanCap =
    typeof budgetCapVnd === 'number' && Number.isFinite(budgetCapVnd) && budgetCapVnd >= 0
      ? Math.trunc(budgetCapVnd)
      : null
  const totalCost = cleanCost === null ? null : cleanCost + cleanFee
  const balanceVnd = walletCheck.balanceVnd
  const remainingAfterSpendVnd =
    balanceVnd !== null && totalCost !== null ? balanceVnd - totalCost : null
  const remainingAfterBillsVnd =
    walletCheck.availableVnd !== null && totalCost !== null
      ? walletCheck.availableVnd - totalCost
      : null

  const todayStr = vietnamDate.format(now)
  const sevenDaysStr = vietnamDate.format(new Date(now.getTime() + 7 * 86_400_000))
  const dueBills = []
  const missingDueDateBills = []
  let runningRemaining = remainingAfterSpendVnd ?? balanceVnd

  for (const bill of wallet?.bills ?? []) {
    if (bill?.paid) continue
    if (!bill?.dueDate && bill?.amountVnd != null) {
      missingDueDateBills.push({
        id: String(bill?.id ?? bill?.label ?? 'bill').slice(0, 64),
        label: String(
          bill?.label ??
            (bill?.id === 'electricity'
              ? 'Tiền điện'
              : bill?.id === 'water'
                ? 'Tiền nước'
                : 'Hóa đơn'),
        ).slice(0, 120),
        amountVnd:
          typeof bill.amountVnd === 'number' && Number.isFinite(bill.amountVnd)
            ? Math.trunc(bill.amountVnd)
            : null,
      })
      continue
    }
    if (bill?.dueDate && bill.dueDate > sevenDaysStr) continue
    if (!bill?.dueDate && bill?.amountVnd == null) continue
    const amount =
      typeof bill.amountVnd === 'number' && Number.isFinite(bill.amountVnd)
        ? Math.trunc(bill.amountVnd)
        : null
    let status = 'unknown'
    let shortfallVnd = null
    if (amount !== null && runningRemaining !== null) {
      if (runningRemaining >= amount) {
        status = 'enough'
        runningRemaining -= amount
      } else {
        status = 'short'
        shortfallVnd = amount - Math.max(0, runningRemaining)
        runningRemaining -= amount
      }
    }
    dueBills.push({
      id: String(bill?.id ?? bill?.label ?? `bill_${dueBills.length + 1}`).slice(0, 64),
      label: String(
        bill?.label ??
          (bill?.id === 'electricity'
            ? 'Tiền điện'
            : bill?.id === 'water'
              ? 'Tiền nước'
              : 'Hóa đơn'),
      ).slice(0, 120),
      amountVnd: amount,
      dueDate: bill?.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(bill.dueDate) ? bill.dueDate : todayStr,
      status,
      shortfallVnd,
    })
    if (dueBills.length >= 10) break
  }

  let verdict = 'unknown'
  let shortfallVnd = null
  if (balanceVnd === null || totalCost === null) {
    verdict = 'unknown'
  } else if (remainingAfterSpendVnd < 0) {
    verdict = 'insufficient_balance'
    shortfallVnd = Math.abs(remainingAfterSpendVnd)
  } else if (remainingAfterBillsVnd !== null && remainingAfterBillsVnd < 0) {
    verdict = 'bill_risk'
    shortfallVnd = Math.abs(remainingAfterBillsVnd)
  } else if (cleanCap !== null && totalCost > cleanCap) {
    verdict = 'over_budget'
    shortfallVnd = totalCost - cleanCap
  } else if (remainingAfterBillsVnd !== null && remainingAfterBillsVnd < 150_000) {
    verdict = 'tight'
  } else {
    verdict = 'safe'
  }

  const pendingIncomingVnd =
    typeof wallet?.pendingIncomingVnd === 'number' &&
    Number.isFinite(wallet.pendingIncomingVnd) &&
    wallet.pendingIncomingVnd > 0
      ? Math.trunc(wallet.pendingIncomingVnd)
      : 0

  return {
    available: wallet !== null && wallet !== undefined,
    currency: 'VND',
    source: 'simulated',
    walletRevision: typeof wallet?.revision === 'number' ? wallet.revision : null,
    balanceVnd,
    pendingIncomingVnd,
    bills7dVnd: balanceVnd !== null ? walletCheck.bills7dVnd : null,
    availableVnd: walletCheck.availableVnd,
    unknownBills: walletCheck.unknownBills,
    itemCostVnd: cleanCost,
    feeVnd: cleanFee,
    totalCostVnd: totalCost,
    budgetCapVnd: cleanCap,
    remainingAfterSpendVnd,
    remainingAfterBillsVnd,
    dueBills,
    missingDueDateBills,
    verdict,
    shortfallVnd,
    balanceRecordedAt: wallet?.balanceRecordedAt ? safeIso(wallet.balanceRecordedAt) : null,
  }
}

/**
 * @param {{ subjectKind?: 'shopping_cart' | 'workshop_ticket' | 'general_spend', subjectLabel: string, itemCostVnd: number | null | undefined, feeVnd?: number, wallet: any, budgetCapVnd?: number | null, now?: Date }} params
 */
export function buildFinanceBudgetBarWidget({
  subjectKind = 'workshop_ticket',
  subjectLabel,
  itemCostVnd,
  feeVnd = 0,
  wallet,
  budgetCapVnd = null,
  now = new Date(),
}) {
  const evaluation = evaluateBudgetFromWallet({ wallet, itemCostVnd, feeVnd, budgetCapVnd, now })
  const {
    balanceVnd,
    pendingIncomingVnd,
    bills7dVnd,
    remainingAfterSpendVnd,
    remainingAfterBillsVnd,
    dueBills,
    verdict,
    shortfallVnd,
    totalCostVnd,
  } = evaluation

  const whyNow =
    verdict === 'insufficient_balance'
      ? `Ví thử hiện có ${formatVnd(balanceVnd)}, chưa đủ cho khoản chi ${formatVnd(totalCostVnd)} (thiếu ${formatVnd(shortfallVnd)}).`
      : verdict === 'bill_risk'
        ? `Ví thử có ${formatVnd(balanceVnd)}, nhưng còn hóa đơn ${formatVnd(bills7dVnd)} trong 7 ngày tới nên sẽ thiếu ${formatVnd(shortfallVnd)}.`
        : verdict === 'over_budget'
          ? `Khoản chi ${formatVnd(totalCostVnd)} vượt trần ngân sách đã đặt (${formatVnd(evaluation.budgetCapVnd)}).`
          : verdict === 'tight'
            ? `Sau khoản chi và hóa đơn 7 ngày, ví thử chỉ còn ${formatVnd(remainingAfterBillsVnd)}.`
            : balanceVnd !== null
              ? `Ví thử có ${formatVnd(balanceVnd)}, đủ chi trả và giữ an toàn cho hóa đơn 7 ngày tới.`
              : 'Chưa có số dư ví thử để đối chiếu.'

  const urgency =
    verdict === 'insufficient_balance' || verdict === 'bill_risk' || verdict === 'over_budget'
      ? 'attention'
      : 'calm'

  const safeBalance = balanceVnd !== null && balanceVnd >= 0 ? balanceVnd : null
  const label =
    String(subjectLabel || 'Khoản chi')
      .trim()
      .slice(0, 160) || 'Khoản chi'

  return {
    id: `w_fin_budget_${sanitizeIdPart(label)}`,
    type: 'finance.budget_bar',
    domain: 'finance',
    source: 'simulated',
    sourceDetail: 'Ví thử theo phiên',
    version: Number(wallet?.revision ?? 1),
    title: 'Tác động ví & hóa đơn 7 ngày',
    subtitle:
      totalCostVnd !== null
        ? `Đối chiếu ${formatVnd(totalCostVnd)} với số dư và hóa đơn`
        : 'Đối chiếu ví thử',
    proactive: {
      whyNow: whyNow.slice(0, 240),
      urgency,
      trigger: 'user_turn_cross_check',
      expiresAt: null,
    },
    data: {
      subjectKind,
      subjectLabel: label,
      currency: 'VND',
      walletRevision: evaluation.walletRevision,
      balanceVnd: safeBalance,
      pendingIncomingVnd,
      itemCostVnd: evaluation.itemCostVnd,
      feeVnd: evaluation.feeVnd,
      estimated: false,
      budgetCapVnd: evaluation.budgetCapVnd,
      remainingAfterSpendVnd,
      dueBillsWindowDays: 7,
      dueBillsTotalVnd: safeBalance !== null ? bills7dVnd : null,
      dueBills,
      remainingAfterBillsVnd,
      verdict,
      shortfallVnd,
      balanceRecordedAt: evaluation.balanceRecordedAt,
    },
    hitlActions: [
      {
        id: 'fin-open-wallet',
        kind: 'navigate',
        label: 'Xem ví và hóa đơn',
        variant: 'secondary',
        icon: 'wallet',
        disabled: false,
        href: '/tai-chinh',
        external: false,
      },
    ],
  }
}

/**
 * @param {{ pool?: any, ownerId?: string | null, wallet?: any, itemCostVnd?: number | null, feeVnd?: number, budgetCapVnd?: number | null, now?: Date, includeRecurring?: boolean, forecast?: ReturnType<typeof forecastCashflow> }} [params]
 */
export async function checkWalletBudget(rawParams = {}) {
  const parsed = checkWalletBudgetInputSchema.safeParse(rawParams ?? {})
  if (!parsed.success) {
    return {
      ...evaluateBudgetFromWallet({ wallet: null }),
      wallet: null,
      historyProjection: null,
      affordable: null,
    }
  }
  const {
    pool = null,
    ownerId = null,
    wallet = undefined,
    itemCostVnd = null,
    feeVnd = 0,
    budgetCapVnd = null,
    includeRecurring = false,
    forecast,
  } = parsed.data
  let now = parsed.data.now ?? new Date()
  const resolvedWallet =
    wallet !== undefined
      ? wallet
      : pool && ownerId
        ? await readWallet(pool, ownerId).catch(() => null)
        : null
  if (includeRecurring && resolvedWallet) now = financeClock(resolvedWallet, now)
  const evaluation = evaluateBudgetFromWallet({
    wallet: resolvedWallet,
    itemCostVnd,
    feeVnd,
    budgetCapVnd,
    now,
  })
  const historyProjection =
    includeRecurring && resolvedWallet && Number.isSafeInteger(evaluation.totalCostVnd)
      ? ((forecast?.amountVnd === evaluation.totalCostVnd
          ? forecast
          : forecastCashflow(resolvedWallet, { amountVnd: evaluation.totalCostVnd }, now)
        ).history?.estimatedForecast ?? null)
      : null
  const estimatedShortfallVnd = historyProjection?.firstShortfallVnd ?? null
  const estimatedRisk =
    estimatedShortfallVnd !== null &&
    !['bill_risk', 'insufficient_balance', 'over_budget'].includes(evaluation.verdict)
  const affordable =
    evaluation.totalCostVnd === null || evaluation.availableVnd === null
      ? null
      : evaluation.totalCostVnd <= evaluation.availableVnd
  return {
    ...evaluation,
    wallet: resolvedWallet,
    historyProjection,
    ...(estimatedRisk && { verdict: 'estimated_shortfall', shortfallVnd: estimatedShortfallVnd }),
    affordable:
      estimatedShortfallVnd !== null ? false : evaluation.totalCostVnd === 0 ? true : affordable,
  }
}
