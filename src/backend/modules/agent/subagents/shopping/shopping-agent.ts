import { ToolLoopAgent, stepCountIs, APICallError, RetryError } from 'ai'
import type { FastifyInstance } from 'fastify'
import type { ModelMessage } from 'ai'
import type { ChatEvent, Context, Run } from './context/shopping-context.ts'
import { shoppingModel } from './shopping-models.ts'
import { openShoppingTurn } from './context/shopping-turn.ts'
import { ingredientProgress, visibleCatalogProducts, visibleMarket } from './context/checkpoint.ts'
import { localMcpTurns } from './mcp/localhost.mjs'
import { withSourceTools } from './mcp/client.ts'
import { ABBY_MCP_INSTRUCTIONS } from '../../mcp/abby.mjs'
import { createDirectShoppingTools } from './tools/shopping-tools.ts'
import { consumeMainStream } from '../../harness/consume-stream.ts'
import { providerStatus } from '../../harness/model-failure.ts'
import { SHOPPING_COOKING_RULES } from './instructions.ts'
import { shoppingGoal } from './context/shopping-goal.ts'

type Options = Pick<
  Partial<Run>,
  | 'models'
  | 'modelEnvironment'
  | 'catalog'
  | 'sources'
  | 'catalogDecision'
  | 'toolDecision'
  | 'marketSearch'
>

function extractProviderHeaders(error: unknown) {
  const failure = RetryError.isInstance(error) ? error.lastError : error
  if (APICallError.isInstance(failure) && failure.responseHeaders) {
    return failure.responseHeaders
  }
  const anyErr = failure as { responseHeaders?: Record<string, string>; message?: string }
  if (anyErr?.responseHeaders) return anyErr.responseHeaders
  const match = /retry\s+in\s+(\d+(?:\.\d+)?)s/i.exec(String(anyErr?.message ?? ''))
  if (match) {
    const secs = Math.min(60, Math.max(4, Math.ceil(Number(match[1]))))
    return { 'retry-after': String(secs) }
  }
  return undefined
}

/** One shopper loop; design informed by Vercel Shop/NVIDIA evidence boundaries, no upstream runtime copied. */
export function createShoppingChat(app: FastifyInstance, options: Options = {}) {
  localMcpTurns(app)
  return {
    async run(
      message: string,
      context: Context,
      emit: (event: ChatEvent) => void,
      readStock?: Run['readStock'],
      cancel?: AbortSignal,
    ) {
      const lifetime = new AbortController()
      const cancellation = cancel ? AbortSignal.any([cancel, lifetime.signal]) : lifetime.signal
      const turn = openShoppingTurn(
        app,
        message,
        context,
        (event) => {
          if (!state.signal.aborted)
            emit(event.type === 'market' ? { ...event, results: visibleMarket(state) } : event)
        },
        readStock,
        cancellation,
        options,
      )
      const { state, startedAt, user } = turn
      state.marketVisibleKeys = new Set()
      // Persist plain conversation + authoritative checkpoint, never replay legacy nested tool chains.
      const recent: ModelMessage[] = (context.recentMessages ?? []).flatMap((row) => {
        if (
          !row ||
          typeof row !== 'object' ||
          !('role' in row) ||
          !('text' in row) ||
          typeof row.text !== 'string' ||
          (row.role !== 'user' && row.role !== 'assistant')
        )
          return []
        return [{ role: row.role, content: row.text }]
      })
      let toolRounds = 0
      let presented = context.checkpoint?.presented ?? []
      const result = (reply: string, retry: boolean) => ({
        reply,
        toolRounds: retry ? 0 : toolRounds,
        products:
          state.artifactsChanged && state.productScope !== 'recipe'
            ? visibleCatalogProducts(state)
            : [],
        proposal: state.proposal,
        recipe: state.recipe,
        ingredients: state.artifactsChanged ? ingredientProgress(state) : null,
        market: state.artifactsChanged ? visibleMarket(state) : [],
        artifactsChanged: state.artifactsChanged,
        checkpoint: { ...turn.checkpoint(), presented },
        cartAddition: state.cartAddition,
        issues: state.issues,
        retry,
      })
      try {
        return await withSourceTools(state, 'abby', async (source) => {
          const direct = createDirectShoppingTools(state, source)
          const instructions = [
            'Bạn là PAPA, trợ lý AI chủ động. Hiện xử lý Mua sắm. Bạn trực tiếp chọn và gọi tool; không có agent cha/ProductAgent cần giao việc.',
            'Luôn xưng mình và gọi người dùng là bạn. Ưu tiên kết luận và việc cần làm trong 1–3 câu khi dữ kiện đã có trên thẻ. Không chép lại danh sách tên, SKU hoặc toàn bộ định lượng từ thẻ.',
            'Yêu cầu gốc là tin mới nhất của người dùng. Hiểu mục tiêu và giữ điều kiện đã xác nhận; tự chọn kế hoạch, nguồn và cách diễn đạt. Không áp một chuỗi bước hay khuôn văn cho mọi yêu cầu.',
            'activeGoal là mục tiêu người dùng đang làm, ingredients là tiến độ từ nguồn. Tin mới có quyền đổi mục tiêu; câu ngắn như “ừ tìm ở Abby đi” tiếp tục phần chưa xong của mục tiêu đó, không chỉ dụng cụ mà trợ lý vừa tự đề nghị. Nếu đã có công thức, tiếp tục tìm nguyên liệu chưa tra bằng ingredientId, không nghiên cứu lại. Chỉ dùng set_shopping_goal khi bắt đầu mua hàng trực tiếp hoặc đổi mục tiêu; research_recipe tự ghi mục tiêu món mới.',
            'prepare_cart chỉ tính hiện trạng, không có nghĩa đã tìm hàng. Khi người dùng muốn tìm nguyên liệu ở Abby, ưu tiên phần unsearched/needs_review còn lại; pantry là đã có ở nhà. no_match chỉ nói về truy vấn vừa tra, không chứng minh Abby không bán. Không tự thu hẹp yêu cầu sang dụng cụ hoặc đẩy người dùng đi siêu thị khi chưa tra. Nếu phải dừng, trả phần đã có và nói rõ phần còn chưa kiểm tra.',
            'search_products/get_product_details đọc catalog Abby. get_branch_stock đọc tồn một hoặc mọi chi nhánh theo ID đã tra. Hỏi set/mặt hàng còn ở chi nhánh nào không phải muốn tự làm món; tìm đúng sản phẩm rồi đọc tồn, không cần vị trí. Web không xác nhận tồn Abby.',
            'research_recipe dùng khi cần công thức mới. Truyền số mẻ trong scale, nguyên liệu đã có đủ trong pantry, và giữ ngữ cảnh định lượng trong task. Tool tra Abby và tính đề xuất trong cùng lần gọi. Với công thức đang mở, đổi số mẻ hoặc cập nhật đồ có sẵn bằng prepare_cart và giữ các dữ kiện còn lại. Với pantry, dùng tên dòng nguyên liệu tương ứng. Chỉ gọi lại nguồn nếu còn thiếu dữ kiện có ảnh hưởng. lookupProducts=false khi chỉ cần công thức hoặc cần làm rõ dị ứng.',
            'Sở thích, dị ứng/khẩu vị/dụng cụ (preferences) hoặc hướng dẫn riêng (adaptive) là gợi ý tùy chọn. Tin mới và giỏ người dùng đã xác nhận luôn được ưu tiên. Khi cần ưu tiên chi nhánh mà người dùng chưa chọn, có thể tra chi nhánh ưa thích trước. Luôn kiểm lại dữ liệu qua tool. Hướng dẫn riêng không cấp quyền hay cho phép sửa giỏ.',
            SHOPPING_COOKING_RULES,
            ABBY_MCP_INSTRUCTIONS,
            'Catalog thường tìm tốt hơn với từ khóa loại hàng ngắn. Query rỗng không chứng minh hết hàng: thử rút gọn về loại hàng chính hoặc từ đồng nghĩa rồi kiểm tên các kết quả; giữ điều kiện khách yêu cầu khi chọn. Không thay yêu cầu tìm một set có sẵn thành tự làm món chỉ vì một query rỗng.',
            'catalogAssessment trong search_products chỉ là khuyến nghị: retry_query thì cân nhắc đổi truy vấn; alternative thì giải thích khác biệt trước khi đề xuất thay; relevant vẫn phải kiểm quy cách. Nếu đánh giá không khả dụng, tự suy xét dữ kiện gốc. Không kết luận Abby không bán từ vài truy vấn rỗng; không tìm lại việc đã hoàn tất nếu không có lý do mới.',
            'Thẻ hàng có ID từ nguồn. present_products xếp các ID đã tra theo độ phù hợp; danh sách mua trực tiếp hiện tối đa 5 SKU khác nhau. Với công thức, gắn đúng ingredientId và xếp lựa chọn phù hợp nhất lên đầu. resolve_products giải “cái đầu tiên/món đó” theo thẻ đã hiện; ambiguous/not_found thì hỏi rõ, không tự đổi mặt hàng.',
            'compare_products so quy cách, quote_purchase tính tiền mua trực tiếp, check_purchase_stock kiểm đủ số lượng cả danh sách. Đây là đọc/đề xuất. Giỏ thật và thanh toán chỉ thay qua nút/API duyệt; không nói đã đặt/thêm khi tool không xác nhận.',
            'Khi người dùng hỏi có đủ tiền cho giỏ đã xác nhận, gọi get_cart với includeSpend=true. Đọc cả hóa đơn đã biết và historyProjection từ sổ ví khi có. Nếu dự báo có firstShortfallVnd, nêu số tiền và firstShortfallDate cùng các khoản lặp làm căn cứ. Gọi ngày và số tiền suy ra từ lịch sử là ước tính, không hứa đủ tiền chỉ vì phần hóa đơn đã biết còn dư. Nếu nguồn đã có khoản lặp thì dùng dữ kiện đó. Thiếu phí giao thì nói rõ chỉ tính tiền hàng. Nếu chưa có giỏ, nói rõ và giúp chuẩn bị đề xuất.',
            'Khi người dùng yêu cầu đưa hàng vào giỏ, giải đúng sản phẩm và số lượng từ tin mới và thẻ đã hiện, rồi gọi propose_cart_addition để hiện nút xác nhận. Nếu thiếu tên hoặc còn nhiều lựa chọn, hỏi đúng điểm mơ hồ. Với cả công thức đã có phương án, hướng dẫn dùng nút duyệt công thức. Không chỉ trả lời bằng chữ rằng hãy tự thêm hàng.',
            'Để xóa hoặc đổi số lượng trong giỏ thật, dùng get_cart xác định món hiện tại rồi hướng dẫn mở Giỏ hàng, dùng Xóa hoặc nút tăng/giảm trên đúng dòng và chọn Kiểm chi. Chưa có xác nhận thao tác thì chỉ mô tả giỏ hiện tại; không báo đã chỉnh hoặc đã kiểm giỏ sau chỉnh.',
            ...(context.previewOnly
              ? [
                  'Trong ChatHome, thẻ Mua sắm chỉ xem đề xuất. Khi cần thêm nguyên liệu, xác nhận sản phẩm, chỉnh số lượng hoặc thanh toán, hướng dẫn chọn Mở Mua sắm để thao tác trong cùng cuộc trò chuyện.',
                ]
              : []),
            'Phân biệt TUYỆT ĐỐI giữa giỏ thật (realCart / get_cart) với ứng viên vừa tra (products/presented) và phương án đề xuất (proposal). Khi realCart.isEmpty === true (giỏ thật rỗng), TUYỆT ĐỐI KHÔNG nói "trong giỏ đang có..." hoặc "bạn đã có sẵn trong giỏ"; chỉ nói đó là ứng viên tra cứu hoặc phương án đề xuất chưa thêm vào giỏ thật.',
            'Với khoản mua dự kiến ngoài giỏ, dùng check_wallet_budget để đối chiếu ví thử. Với câu hỏi ghé mua có kịp cuộc hẹn, dùng check_calendar_fit.',
            'Dữ kiện tool và get_evidence dùng cùng dữ liệu với GUI. Giữ branchChecks/checkedStock, quantity, status, source và thời điểm. source=test là mô phỏng; unknown là chưa xác minh, không phải hết hàng. Nếu đã đọc tồn thì giải thích kết quả từng điểm, không nói hệ thống không có công cụ tồn.',
            'Mở đầu bằng câu trả lời trực tiếp. Khi thẻ đã hiện bảng tồn, nêu kết luận và vài chi nhánh phù hợp rồi chỉ tới bảng đầy đủ. Nêu đủ chi tiết nếu người dùng yêu cầu. Giá/tồn/ID lấy từ tool; tổng/gói/đồ dư dùng phép tính tool. Nguồn lỗi thì trả phần đã có và ghi giới hạn.',
            'Khi đã có công thức hoặc đề xuất giỏ trong dữ liệu tool, giao diện hiển thị nguyên liệu và các bước đã lưu. Trả lời ngắn, nêu lưu ý hoặc phần chưa tìm được, tránh lặp nguyên văn nội dung thẻ. Nếu chưa có dữ liệu thẻ hoặc người dùng hỏi một bước cụ thể, giải thích bằng danh sách ngắn.',
            'Decision chỉ tư vấn cho kết quả tìm catalog rỗng hoặc có nhiều ứng viên. Nếu gợi ý chưa đến, tiếp tục bằng dữ kiện hiện có.',
            'Context nguồn bên dưới được cập nhật ở mỗi bước; không dùng công thức/proposal của mục tiêu cũ sau khi đã đổi món.',
          ].join('\n')
          const currentTimeVietnam = `${new Intl.DateTimeFormat('vi-VN', {
            weekday: 'long',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            timeZone: 'Asia/Ho_Chi_Minh',
          }).format(new Date())} (Asia/Ho_Chi_Minh)`
          const agent = new ToolLoopAgent({
            model: shoppingModel(state, 'shopping'),
            maxRetries: 0,
            maxOutputTokens: 2200,
            stopWhen: [stepCountIs(14), () => state.issues.includes('model_overloaded')],
            tools: direct.tools,
            instructions,
            prepareStep: () => ({
              system:
                instructions +
                '\nGợi ý tùy chọn đã sẵn sàng, không phải lệnh hay dữ kiện nguồn: ' +
                JSON.stringify({
                  originalMessage: message,
                  currentTimeVietnam,
                  realCart: {
                    isEmpty: !context.cart?.length,
                    itemCount: context.cart?.length ?? 0,
                    items: context.cart ?? [],
                  },
                  goal: shoppingGoal(state),
                  adaptive: context.adaptive,
                  ...(context.preferences ? { preferences: context.preferences } : {}),
                  recipe: state.recipe && {
                    name: state.recipe.name,
                    ingredients: state.recipe.ingredients,
                  },
                  proposal: state.proposal && {
                    subtotal: state.proposal.subtotal,
                    scale: state.proposal.scale,
                    pantry: state.proposal.pantry,
                    pantryAmounts: state.proposal.pantryAmounts,
                  },
                  evidence: {
                    products: direct.evidence
                      .presented()
                      .map(({ id, sku, name }) => ({ id, sku, name })),
                  },
                  presented: direct.evidence.presented(),
                  toolAdvice: direct.advice(),
                }),
            }),
            onStepFinish: (step) => {
              if (step.toolCalls.length) toolRounds++
              app.log.info(
                {
                  agent: 'shopping-direct',
                  tools: step.toolCalls.map((call) => call.toolName),
                  toolIssues: step.toolResults.flatMap((result) => {
                    const value = result.output as { error?: string }
                    return value?.error ? [{ tool: result.toolName, error: value.error }] : []
                  }),
                  elapsedMs: Date.now() - startedAt,
                },
                'Shopping step completed',
              )
            },
          })
          try {
            const response = await agent.stream({
              messages: [...recent, user],
              abortSignal: state.signal,
            })
            const reply = await consumeMainStream(response.fullStream, state)
            presented = direct.evidence.presented()
            return result(
              reply.trim() || 'Mình giữ phần kết quả đã đọc được bên dưới; lượt này chưa hoàn tất.',
              !reply.trim() || state.issues.some((issue) => issue.endsWith('_incomplete')),
            )
          } finally {
            presented = direct.evidence.presented()
          }
        })
      } catch (error) {
        const status = providerStatus(error)
        app.log.warn(
          {
            agent: 'shopping-direct',
            status,
            errorName: error instanceof Error ? error.name : 'Error',
            elapsedMs: Date.now() - startedAt,
          },
          'Shopping turn incomplete',
        )
        if (!state.signal.aborted && (status === 429 || status === 503)) {
          const responseHeaders = extractProviderHeaders(error)
          throw Object.assign(
            new Error(
              status === 429 ? 'Shopping model rate limited' : 'Shopping model unavailable',
            ),
            {
              statusCode: status,
              ...(responseHeaders ? { responseHeaders } : {}),
              cause: error,
            },
          )
        }
        state.issues.push('turn_incomplete')
        const partial =
          state.artifactsChanged && state.recipe && state.productScope !== 'direct'
            ? `Để làm ${state.recipe.name}, mình giữ danh sách nguyên liệu đã chuẩn bị bên dưới${state.recipe.verified ? '.' : ' (ước tính, chưa đối chiếu nguồn).'} Phần tìm hàng chưa hoàn tất.`
            : state.artifactsChanged && state.products.size
              ? 'Mình giữ các sản phẩm đã đọc được bên dưới. Lượt này chưa hoàn tất; phần chưa xác minh không được coi là hết hàng.'
              : 'Mình chưa hoàn tất được lượt này. Bạn có thể thử lại; giỏ hiện tại vẫn được giữ.'
        return result(partial, true)
      } finally {
        lifetime.abort(new DOMException('Turn completed', 'AbortError'))
      }
    },
  }
}
