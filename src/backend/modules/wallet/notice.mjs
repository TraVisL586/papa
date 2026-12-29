const money = (value) => new Intl.NumberFormat('vi-VN').format(value) + ' ₫'
export function cashflowMessage(artifact, enabled = true) {
  const inferred =
    artifact.status !== 'short' && artifact.history?.estimatedForecast?.status === 'short'
  const alert =
    artifact.status === 'short' ? artifact : inferred ? artifact.history.estimatedForecast : null
  let message
  if (!enabled)
    message =
      'Bạn đã tắt theo dõi dòng tiền. Khi cần, mình vẫn có thể cùng bạn xem lại dự báo của ví.'
  else if (alert)
    message =
      (inferred ? 'Nhìn các khoản lặp trong lịch sử, ' : 'Sau khi kiểm các hóa đơn đã biết, ') +
      (alert.firstShortfallVnd != null && alert.firstShortfallDate
        ? `mình thấy ví có thể bắt đầu thiếu ${money(alert.firstShortfallVnd)} vào ${alert.firstShortfallDate.split('-').reverse().join('/')}`
        : `mình thấy ví có thể thiếu đến ${money(alert.shortfallVnd)} trong kỳ`) +
      '. Mình đã chuẩn bị các khoản cần chừa tiền. Bạn muốn xem lại cùng mình không?'
  else if (artifact.status === 'incomplete')
    message =
      'Mình chưa có đủ số dư hoặc thông tin hóa đơn để kết luận ví có đủ tiền không. Bạn bổ sung giúp mình trong ví nhé?'
  else
    message =
      'Theo dữ liệu hiện tại, mình chưa thấy nguy cơ thiếu tiền trong khoảng đang theo dõi. Bạn có thể xem lại các khoản dự kiến ở đây.'
  return {
    subject: 'Dòng tiền của bạn',
    message,
    source: 'simulated',
    status: !enabled || (!alert && artifact.status !== 'incomplete') ? 'closed' : 'open',
    actionLabel: 'Xem dự báo',
  }
}
