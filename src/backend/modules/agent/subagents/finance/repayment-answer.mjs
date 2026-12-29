const money = (value) => new Intl.NumberFormat('vi-VN').format(value) + ' ₫'

// Source-only degraded response, used when the model cannot answer within its budget.
export function repaymentFallback(context) {
  const record = context.facts.reconciliation.value
  if (record.detection && record.detection.state !== 'verified')
    return 'Khoản này chưa có căn cứ cần hoàn hoặc đang được kiểm lại. Mình đã dừng lời nhắc thu tiền. Đây là dữ liệu mô phỏng.'
  const count = record.counts?.matched ?? record.matched?.length ?? 0
  const review = record.counts?.needsReview ?? record.needsReview?.length ?? 0
  const pending = record.counts?.pending ?? record.pending?.length ?? 0
  const unassigned = record.counts?.unassigned ?? record.unassigned?.length ?? 0
  let text =
    record.kind === 'invoice'
      ? 'Đây là hồ sơ hóa đơn đề nghị hoàn ứng'
      : 'Khoản ứng trước' +
        (record.advance?.amountVnd != null ? ' ' + money(record.advance.amountVnd) : '')
  text += `. Hồ sơ ghi nhận ${count} khoản đã ghép, tổng ${money(record.receivedVnd ?? 0)}.`
  if (review)
    text += ` Có ${review} khoản đã vào ví nhưng chưa đủ căn cứ ghép vào hồ sơ; bạn có thể mở chi tiết và xem lý do.`
  if (unassigned)
    text += ` Có ${unassigned} khoản tiền vào chưa gắn hồ sơ và chưa xác định là tiền hoàn.`
  if (pending) text += ` ${pending} khoản đang chờ ghi sổ, chưa được tính là đã nhận.`
  text +=
    record.remainingVnd == null
      ? ' Chưa có mục tiêu thu đã xác nhận nên mình chưa kết luận còn thiếu bao nhiêu.'
      : ` Phần chưa nhận theo dữ kiện đã xác nhận là ${money(record.remainingVnd)}.`
  if (record.status === 'settled' || record.status === 'archived') text += ' Hồ sơ đã dừng nhắc.'
  return text + ' Đây là dữ liệu mô phỏng.'
}
