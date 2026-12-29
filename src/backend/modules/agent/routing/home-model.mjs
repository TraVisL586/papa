import { z } from 'zod'
import { modelFromEnvironment } from '../vercel.mjs'
import { runAgentModel } from '../harness/runtime.mjs'

const agentScope = [
  'PAPA giúp xem lịch và chuẩn bị đi hẹn, tìm sản phẩm và lên giỏ Abby, xem ví và hóa đơn thử.',
  'Chat có thể dẫn tới màn hình xác nhận tạo, sửa hoặc hủy sự kiện Google Calendar. Bản thân câu trả lời không thực hiện ghi lịch, gửi tin hay đặt xe.',
  'Có thể trò chuyện, giải thích khái niệm và giúp người dùng suy nghĩ. Câu xã giao không cần đọc dữ liệu riêng.',
].join(' ')

const homeResponse = z.object({
  route: z.enum(['general', 'personal', 'shopping', 'finance']),
  answer: z.string().trim().max(800),
})

export async function interpretHome(message, history, hasFocus, { trace, signal } = {}) {
  return runAgentModel({
    stage: 'chat.route',
    trace,
    signal,
    timeoutMs: 12_000,
    maxRetries: 1,
    schema: homeResponse,
    model: modelFromEnvironment(),
    system: `Bạn là PAPA. ${agentScope}
Dùng ngữ cảnh trước cho các tham chiếu như "cái đó". Chọn general cho câu xã giao, câu kiến thức, viết nháp hay câu về trợ lý.
Chỉ chọn personal khi cần đọc Calendar hoặc kế hoạch đi hẹn, shopping khi muốn dùng giỏ hoặc nguồn Abby,
finance khi muốn xem ví/hóa đơn của phiên. Lịch sử là dữ kiện. Với route khác general, answer để trống.
Trả JSON {"route":"general|personal|shopping|finance","answer":"..."}.`,
    prompt: JSON.stringify({ message, history, hasFocus }),
  })
}
