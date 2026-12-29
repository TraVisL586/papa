import { forecastCashflow } from '../../../wallet/forecast.mjs'

const money = (value) => new Intl.NumberFormat('vi-VN').format(value) + ' ₫'
const displayDay = (value) => (value ? value.slice(8) + '/' + value.slice(5, 7) : '')

// Saved turns predating the paired fields still contain the supporting timeline.
export function forecastEvidence(forecast, branch) {
  if (!forecast) return
  const history = forecast.history?.estimatedForecast
  const estimated =
    branch === 'estimated' ||
    (!branch && forecast.status !== 'short' && history?.status === 'short')
  if (estimated && !history) return
  const projection = estimated ? history : forecast
  const events = (projection.timeline ?? []).map((row) => ({
    date: row.date ?? (row.overdue ? forecast.today : row.dueDate),
    label: row.label,
    amountVnd: estimated ? row.amountVnd : row.amountVnd == null ? null : -row.amountVnd,
    projectedBalanceVnd: row.projectedBalanceVnd,
  }))
  const firstDate = projection.firstShortfallDate
  const firstBalance = events.findLast((row) => row.date === firstDate)?.projectedBalanceVnd
  const firstAmount = projection.firstShortfallVnd ?? (firstBalance < 0 ? -firstBalance : null)
  const peakDate =
    projection.peakShortfallDate ??
    events.find((row) => row.projectedBalanceVnd === -projection.shortfallVnd)?.date
  return {
    estimated,
    status: projection.status,
    balanceVnd: forecast.balanceVnd,
    pendingIncomingVnd: forecast.pendingIncomingVnd,
    through: projection.through,
    days: forecast.days,
    purchaseAmountVnd: forecast.amountVnd,
    first: firstDate && firstAmount != null ? { date: firstDate, amountVnd: firstAmount } : null,
    peak:
      projection.shortfallVnd > 0 && peakDate
        ? { date: peakDate, amountVnd: projection.shortfallVnd }
        : null,
    events: events.filter((row) => row.date && (!peakDate || row.date <= peakDate)).slice(0, 20),
  }
}

function describeForecast(facts) {
  if (!facts) return 'Mình chưa có dự báo để đối chiếu.'
  if (facts.status === 'incomplete')
    return 'Dữ kiện trong ví còn thiếu nên mình chưa xác định được mức hụt.'
  if (!facts.first) return 'Theo dữ kiện đang xét, ví chưa có dấu hiệu thiếu trong kỳ dự báo.'
  const { first, peak } = facts
  const start = facts.balanceVnd == null ? '' : `Ví có ${money(facts.balanceVnd)} đã ghi sổ. `
  const purchase =
    facts.purchaseAmountVnd > 0
      ? `Dự báo có tính khoản chi giả định ${money(facts.purchaseAmountVnd)}. `
      : ''
  const causes = facts.events
    .filter((row) => row.date <= first.date && row.amountVnd < 0)
    .map((row) => `${row.label} (${money(-row.amountVnd)})`)
  const initial =
    (causes.length ? 'Các khoản chi đến mốc đó gồm ' + causes.join(', ') + '. ' : '') +
    `Ví ${facts.estimated ? 'có thể ' : 'dự kiến '}bắt đầu thiếu ${money(first.amountVnd)} ngày ${displayDay(first.date)}.`
  const laterCharges =
    peak &&
    facts.events
      .filter((row) => row.date > first.date && row.date <= peak.date && row.amountVnd < 0)
      .map((row) => `${row.label} (${money(-row.amountVnd)})`)
  const next =
    peak && peak.amountVnd > first.amountVnd
      ? ` Mức hụt cao nhất là ${money(peak.amountVnd)} ngày ${displayDay(peak.date)}.` +
        (laterCharges.length
          ? ' Các khoản chi sau mốc đầu gồm ' + laterCharges.join(', ') + '.'
          : '')
      : ''
  return (
    start +
    purchase +
    initial +
    next +
    (facts.pendingIncomingVnd > 0
      ? ` Khoản ${money(facts.pendingIncomingVnd)} chờ ghi sổ chưa được cộng vào ví.`
      : '') +
    (facts.estimated ? ' Đây là ước tính từ lịch sử mô phỏng.' : '')
  )
}

export function financePurchaseReply(forecast, budgetCapVnd) {
  const { amountVnd } = forecast
  const summary = [`Mình đã kiểm khoản chi ${money(amountVnd)} theo ví thử.`]
  if (budgetCapVnd !== null && amountVnd > budgetCapVnd) {
    summary.push(`Khoản chi vượt trần ${money(amountVnd - budgetCapVnd)}.`)
  }
  const known = forecastEvidence(forecast, 'known')
  summary.push(
    known.first
      ? `Với các khoản đã biết, ví dự kiến bắt đầu thiếu ${money(known.first.amountVnd)} ngày ${displayDay(known.first.date)}.`
      : `Sau các hóa đơn đã biết, ví dự kiến còn ${money(forecast.projectedBalanceVnd)}.`,
  )
  const estimated = forecastEvidence(forecast, 'estimated')
  if (estimated?.first) {
    summary.push(
      `Tính thêm khoản lặp ước tính, ví có thể bắt đầu thiếu ${money(estimated.first.amountVnd)} ngày ${displayDay(estimated.first.date)}.`,
    )
  }
  return summary.join(' ')
}

export function financeDecisionReply({
  decision,
  wallet,
  forecast,
  historical,
  currentCart,
  cases,
  caseSourceUnavailable,
  purchaseForecast,
  overview,
  spending,
  now,
}) {
  const current = forecastEvidence(forecast, decision?.projection)
  const balance =
    wallet.balanceVnd == null
      ? 'Số dư ví mô phỏng chưa xác minh.'
      : `Số dư ví mô phỏng đã ghi sổ là ${money(wallet.balanceVnd)}.`
  const clarify = 'Bạn muốn mình xem khoản nào hoặc giải thích con số nào trong ví?'
  if (!decision) return balance + ' ' + clarify
  const previous =
    historical &&
    (decision.projection ? historical[decision.projection + 'Forecast'] : historical.forecast)
  const branch =
    decision.projection ?? (previous ? (previous.estimated ? 'estimated' : 'known') : undefined)
  const cartUnavailable = historical?.cartRevision != null && currentCart?.amountVnd == null
  const amountVnd =
    historical?.cartRevision != null ? currentCart?.amountVnd : previous?.purchaseAmountVnd
  const options = { days: previous?.days, amountVnd }
  const comparable =
    previous && !cartUnavailable && forecastEvidence(forecastCashflow(wallet, options, now), branch)
  const unavailable = 'Mình chưa xác minh được giá giỏ hiện tại để tính lại.'
  const summaries = decision.intents.map((intent) => {
    switch (intent) {
      case 'explain_forecast': {
        if (!previous) return describeForecast(current)
        const before = describeForecast(previous)
        return historical.walletRevision === wallet.revision &&
          previous.through === comparable?.through &&
          (historical.cartRevision == null || historical.cartRevision === currentCart?.revision)
          ? before
          : 'Theo dự báo bạn vừa xem, ' +
              before +
              ' Với dữ liệu hiện tại, ' +
              (cartUnavailable ? unavailable : describeForecast(comparable))
      }
      case 'refresh_forecast':
        return cartUnavailable ? unavailable : describeForecast(previous ? comparable : current)
      case 'advice': {
        if (!current?.first)
          return (
            balance +
            ' Bạn có thể rà các khoản chi linh hoạt gần đây và chọn một khoản để giảm trước.'
          )
        const priority = current.events
          .filter((row) => row.date <= current.first.date && row.amountVnd < 0)
          .reduce(
            (largest, row) => (!largest || row.amountVnd < largest.amountVnd ? row : largest),
            null,
          )
        return (
          (priority
            ? `Bắt đầu bằng việc kiểm tra khoản ${priority.label} (${money(-priority.amountVnd)}).`
            : 'Ưu tiên giữ tiền cho nghĩa vụ sắp tới.') +
          ' Sau đó hoãn những khoản chi chưa cần nếu có thể.'
        )
      }
      case 'financial_overview': {
        const recent =
          overview?.netVnd == null
            ? 'Chưa đủ giao dịch ghi sổ để nhận xét thu chi 30 ngày.'
            : overview.netVnd === 0
              ? 'Thu và chi 30 ngày đang cân bằng.'
              : overview.netVnd > 0
                ? 'Thu 30 ngày đang cao hơn chi.'
                : 'Chi 30 ngày đang cao hơn thu.'
        return recent + ' ' + describeForecast(forecastEvidence(forecastCashflow(wallet, {}, now)))
      }
      case 'balance':
        return (
          balance +
          (wallet.pendingIncomingVnd > 0
            ? ` Còn ${money(wallet.pendingIncomingVnd)} chờ ghi sổ.`
            : '')
        )
      case 'spending_breakdown': {
        if (!spending) return 'Mình chưa tổng hợp được các khoản chi của kỳ này.'
        const highest = spending.groups[0]
        return highest
          ? `Trong 30 ngày gần nhất của sổ ví thử, ${highest.label} là nhóm có tổng chi cao nhất, ${money(highest.amountVnd)} qua ${highest.count} giao dịch.`
          : 'Sổ ví thử chưa có khoản chi đã ghi sổ trong kỳ 30 ngày này.'
      }
      case 'monthly_spending': {
        const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })
        const month = forecast.today.slice(0, 7)
        const spend = (wallet.transactions ?? []).reduce((sum, row) => {
          if (row.status !== 'posted' || row.amountVnd >= 0) return sum
          const day = calendar.format(new Date(row.occurredAt))
          return day.startsWith(month) && day <= forecast.today ? sum - BigInt(row.amountVnd) : sum
        }, 0n)
        return `Sổ ví mô phỏng đã ghi ${money(spend)} tiền chi trong tháng ${month.slice(5)}/${month.slice(0, 4)} tới ngày ${displayDay(forecast.today)}.`
      }
      case 'pending_scenario': {
        if (!(wallet.pendingIncomingVnd > 0))
          return 'Ví hiện chưa có tiền về đang chờ ghi sổ để đưa vào giả định này.'
        if (!purchaseForecast && cartUnavailable) return unavailable
        const scenario = purchaseForecast
          ? { days: purchaseForecast.days, amountVnd: purchaseForecast.amountVnd }
          : options
        const hypothetical = forecastEvidence(
          forecastCashflow(
            wallet,
            { ...scenario, pendingCreditVnd: wallet.pendingIncomingVnd },
            now,
          ),
          purchaseForecast ? undefined : branch,
        )
        if (!hypothetical || hypothetical.status === 'incomplete')
          return 'Ngay cả khi tiền chờ về kịp, vẫn cần bổ sung dữ kiện để kết luận.'
        const result = hypothetical.first
          ? `ví vẫn có thể thiếu ${money(hypothetical.first.amountVnd)} ngày ${displayDay(hypothetical.first.date)}`
          : 'ví dự kiến không hụt trong kỳ đang xét'
        return `Nếu toàn bộ ${money(wallet.pendingIncomingVnd)} được ghi sổ ngay, ${result}. Đây là giả định trên ví mô phỏng.`
      }
      case 'repayment': {
        if (caseSourceUnavailable)
          return 'Mình chưa đọc được hồ sơ đối soát trong lượt này. Bạn có thể mở Tài chính để kiểm tra.'
        const record = cases.length === 1 ? cases[0] : null
        if (!record) return 'Bạn muốn mình kiểm khoản ứng, cọc hoặc hoàn ứng nào?'
        return (
          `Hồ sơ mô phỏng đã ghi nhận ${money(record.receivedVnd)}.` +
          (record.remainingVnd === null
            ? ' Chưa có mục tiêu thu nên chưa tính được số còn thiếu.'
            : ` Còn ${money(record.remainingVnd)} theo mục tiêu đã xác nhận.`)
        )
      }
      default:
        return clarify
    }
  })
  return [...new Set(summaries)].join(' ')
}
