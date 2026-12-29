import { tool } from 'ai'
import { z } from 'zod'
import { agentDomains, type AgentTask, type TaskOutcome } from '../contracts/agent-turn.ts'

// Hermes delegate_task accepts a clear goal and independent tasks as a batch.
export function createDelegateTool(run: (task: AgentTask) => Promise<TaskOutcome>) {
  const task = z.object({ domain: z.enum(agentDomains), goal: z.string().trim().min(1).max(1200) })
  return tool({
    description:
      'Giao mục tiêu đọc nguồn hoặc chuẩn bị đề xuất cho các miền. Finance đọc ví/lịch sử hiện tại trước mọi đánh giá tài chính cá nhân (khả năng tiết kiệm, mức chi, ngân sách, khả năng chi trả, dòng tiền, đối soát); không yêu cầu người dùng tự cung cấp lại dữ liệu có thể đọc. Gộp tối đa hai tác vụ độc lập. Nếu bước B cần kết quả A, giao A trước rồi đánh giá kết quả trước khi gọi B.',
    inputSchema: z.object({
      tasks: z.array(task).min(1).max(2),
      completeTurn: z
        .boolean()
        .default(false)
        .describe(
          'Đặt true khi nhóm tác vụ này giải quyết đầy đủ yêu cầu hiện tại và không còn bước phụ thuộc sau đó; backend dùng câu trả lời miền sau kiểm nguồn.',
        ),
    }),
    async execute({ tasks }) {
      const outcomes = await Promise.all(tasks.map(run))
      return outcomes.map((outcome) =>
        outcome.status === 'ok'
          ? {
              domain: outcome.domain,
              status: outcome.status,
              summary:
                outcome.domain === 'finance'
                  ? 'Kết quả Tài chính sẽ được kiểm lại để trả cho người dùng. Nếu cần kiểm chi một phương án mua sắm, giao Shopping đọc hoặc chuẩn bị giỏ, rồi giao Finance kiểm giỏ theo ví hiện tại.'
                  : outcome.domain === 'personal' &&
                      (outcome.response.calendarEpoch || outcome.response.calendarBasis?.length)
                    ? 'Đã đọc lịch. Backend sẽ kiểm phiên bản và trình bày dữ kiện Calendar khi hoàn tất lượt.'
                    : outcome.response.answer.slice(0, 800),
            }
          : outcome,
      )
    },
  })
}
