import { shouldAskRepayment } from './follow-up-policy.mjs'
const money = (value) => new Intl.NumberFormat('vi-VN').format(value) + ' ₫'
const day = (value) =>
  Number.isFinite(Date.parse(value))
    ? new Intl.DateTimeFormat('vi-VN', {
        day: '2-digit',
        month: '2-digit',
        timeZone: 'Asia/Ho_Chi_Minh',
      }).format(new Date(value))
    : 'chưa rõ ngày'
const name = (value) => String(value || 'khoản chuyển trước').slice(0, 80)

/** User-facing copy from reconciled source facts; never infer missing terms or execute an action. */
export function repaymentMessage(record) {
  const subject = name(record.advance.label)
  const closed = !shouldAskRepayment(record)
  let message
  if (record.detection && record.detection.state !== 'verified')
    message =
      record.detection.state === 'needs_revalidation'
        ? `Mình đang kiểm lại căn cứ của khoản ${subject}. Chưa có kết luận đây là khoản cần hoàn, nên mình không nhắc thu tiền.`
        : `Sau khi kiểm lại, khoản ${subject} chưa có căn cứ là tiền ứng hộ cần nhận lại. Mình đã dừng lời nhắc này.`
  else if (closed)
    message =
      record.status === 'archived'
        ? `Hồ sơ ${subject} đã được lưu lại từ dữ liệu thử trước. Mình không nhắc tiếp hồ sơ này.`
        : record.kind === 'memo' && record.receivedVnd >= record.advance.amountVnd
          ? `Mình đã thấy tiền chuyển lại khớp mã bằng khoản ${subject}. Chưa xác nhận mục tiêu thu, nên mình giữ thông tin để bạn xem và không hỏi hoàn thêm.`
          : record.kind === 'invoice'
            ? record.remainingVnd === 0
              ? `Khoản chi cho ${subject} đã được đối soát hoàn đủ. Mình không nhắc nộp thêm hồ sơ này.`
              : `Bạn đã xác nhận nộp hóa đơn cho ${subject}. Mình đã dừng nhắc nộp hồ sơ này.`
            : record.remainingVnd === 0
              ? `Khoản ${subject} đã được đối soát đủ theo dữ kiện đã xác nhận. Mình không nhắc thu thêm.`
              : `Bạn đã xác nhận nhận đủ khoản ${subject}. Mình đã dừng nhắc hồ sơ này.`
  else if (record.kind === 'invoice') {
    const doc = record.documents?.[0]
    message = `Hóa đơn ${money(record.advance.amountVnd)} cho ${name(doc?.workLabel || subject)} vẫn được bản kê ghi là chưa nộp. Mình đã chuẩn bị các thông tin liên quan. Bạn muốn mình gom thành bản kê để bạn gửi không?`
  } else if (record.kind === 'rental') {
    message =
      `Về khoản cọc ${money(record.advance.amountVnd)} tại ${subject}: đã có xác nhận trả đồ và biên nhận hẹn hoàn ngày ${day(record.dueAt)}. ` +
      (record.receivedVnd
        ? `Mình đã đối soát ${money(record.receivedVnd)}, còn ${money(record.remainingVnd)} theo biên nhận. `
        : 'Mình chưa thấy khoản hoàn khớp trong sổ đã kết nối. ') +
      'Bạn đã nhận lại phần tiền này qua nguồn khác chưa?'
  } else if (record.remainingVnd !== null && record.needsReview?.length) {
    message =
      `Mình đã đối soát khoản ${subject}: ghép được ${money(record.receivedVnd)}, còn ${money(record.remainingVnd)} chưa được đối soát theo phần chia đã xác nhận. ` +
      `Có ${record.needsReview.length} khoản tiền về đang chờ xác nhận, nên chưa thể kết luận người nào chưa trả. Bạn kiểm tra giúp các khoản này có thuộc lần ứng đó không?`
  } else if (record.remainingVnd !== null) {
    message = `Mình vừa kiểm khoản ${subject} ngày ${day(record.advance.occurredAt)}. Đã đối soát được ${money(record.receivedVnd)}, còn ${money(record.remainingVnd)} theo phần đã xác nhận. Bạn đã nhận phần còn lại bằng tiền mặt hoặc qua tài khoản khác chưa?`
  } else {
    message =
      `Mình vừa rà khoản ứng trước ${money(record.advance.amountVnd)} ngày ${day(record.advance.occurredAt)}${record.advance.memo ? ' (' + name(record.advance.memo) + ')' : ' cho ' + subject}. ` +
      (record.matched?.length
        ? `Đã thấy ${record.matched.length} khoản chuyển lại khớp mã, tổng ${money(record.receivedVnd)}. `
        : 'Chưa thấy khoản chuyển lại đủ căn cứ để ghép. ') +
      (record.needsReview?.length
        ? `Có thêm ${record.needsReview.length} khoản có thể liên quan đang chờ xác nhận. `
        : '') +
      (record.unassigned?.length
        ? `Có ${record.unassigned.length} khoản tiền vào chưa gắn hồ sơ; mình chưa xác định đó là tiền hoàn. `
        : '') +
      'Chưa rõ phần của riêng bạn nên mình chưa kết luận còn thiếu bao nhiêu. Bạn đã nhận đủ tiền hoàn cho khoản này chưa?'
  }
  return {
    subject,
    message,
    source: 'simulated',
    status: closed ? 'closed' : 'open',
    hidden: Boolean(record.detection && record.detection.state !== 'verified'),
    actionLabel: record.kind === 'invoice' ? 'Xem hóa đơn' : 'Xem đối soát',
  }
}
