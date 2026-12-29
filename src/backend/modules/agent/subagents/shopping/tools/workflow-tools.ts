import { tool } from 'ai'
import { z } from 'zod'
import { createRecipeProposal } from '../../../../shopping/recipe-plan.mjs'
import { researchRecipe } from '../recipe-agent.ts'
import type { MarketBatch, Run } from '../context/shopping-context.ts'
import { isModelOverloaded } from '../../../harness/model-failure.ts'
import { readMcpResult, withSourceTools } from '../mcp/client.ts'

export function createShoppingWorkflowTools(run: Run) {
  let marketCalls = 0
  return {
    search_market: tool({
      description:
        'Tìm web nơi bán/sản phẩm ngoài Abby hoặc món ăn ngay. Không cung cấp tồn chi nhánh Abby: việc đó giao find_products. Link/snippet web chưa xác minh giá/tồn/khoảng cách.',
      inputSchema: z.object({
        query: z.string().trim().min(1).max(160),
        area: z.string().trim().max(120).optional(),
        purpose: z.enum(['products', 'stores', 'ideas']),
        refresh: z.boolean().optional(),
      }),
      execute: async ({ refresh = false, ...input }) => {
        const key = JSON.stringify([
          input.purpose,
          input.query.toLocaleLowerCase(),
          input.area?.toLocaleLowerCase() ?? '',
        ])
        const saved = run.market.get(key)
        if (saved && saved.status !== 'unavailable' && !refresh) {
          run.emit({ type: 'market', results: [...run.market.values()] })
          return saved
        }
        let pending = run.marketPending.get(key)
        if (!pending) {
          if (++marketCalls > 4)
            return { error: 'market_tool_budget', next: 'Trả kết quả đã có và phần chưa xác minh.' }
          run.emit({
            type: 'progress',
            message:
              input.purpose === 'stores'
                ? 'Mình đang tìm nơi bán theo khu vực bạn nêu…'
                : 'Mình đang tìm các lựa chọn và nguồn để bạn xem…',
          })
          pending = withSourceTools(run, 'market', async (tools) =>
            readMcpResult(
              await tools.search_market.execute!(input, {
                toolCallId: crypto.randomUUID(),
                messages: [],
                abortSignal: run.signal,
              }),
            ),
          )
          run.marketPending.set(key, pending)
        }
        try {
          const result = await pending
          run.signal.throwIfAborted()
          if (run.market.size >= 8 && !run.market.has(key))
            run.market.delete(run.market.keys().next().value!)
          run.market.set(key, result)
          run.emit({ type: 'market', results: [...run.market.values()] })
          return result
        } catch {
          run.signal.throwIfAborted()
          run.issues.push('market_incomplete')
          return {
            error: 'market_unavailable',
            next: 'Giữ phần đã có. Không khẳng định đã tìm thấy cửa hàng.',
          }
        } finally {
          if (run.marketPending.get(key) === pending) run.marketPending.delete(key)
        }
      },
    }),
    research_recipe: tool({
      description: 'Giao agent công thức tự tìm nguồn, đọc và bàn giao danh sách nguyên liệu.',
      inputSchema: z.object({ task: z.string().min(1).max(1800) }),
      execute: async ({ task }) => {
        try {
          return await researchRecipe(run, task)
        } catch (error) {
          run.issues.push('recipe_agent_incomplete')
          if (isModelOverloaded(error)) {
            run.issues.push('model_overloaded')
            throw error
          }
          run.app.log.warn(
            { errorName: error instanceof Error ? error.name : 'Error' },
            'Recipe subagent incomplete',
          )
          return {
            error: 'recipe_agent_incomplete',
            recipe: run.recipe,
            next: 'Có thể giao lại với yêu cầu gợi ý nguyên liệu bằng kiến thức, rồi tra Abby.',
          }
        }
      },
    }),
    prepare_cart: tool({
      description:
        'Tính đề xuất giỏ từ công thức hiện tại và sản phẩm đã chọn, giữ giỏ thật để người dùng duyệt.',
      inputSchema: z.object({
        scale: z.number().positive().max(30).optional(),
        pantry: z.array(z.string().max(80)).max(24).optional(),
        pantryAmounts: z
          .array(
            z.object({
              ingredientId: z.string().max(80),
              amount: z.number().finite().nonnegative(),
              unit: z.enum(['g', 'ml', 'piece', 'unknown']),
            }),
          )
          .max(24)
          .optional(),
      }),
      execute: async ({
        scale = run.recipeInputs?.scale ?? 1,
        pantry = run.recipeInputs?.pantry ?? [],
        pantryAmounts = run.recipeInputs?.pantryAmounts,
      }) => {
        if (run.productScope === 'direct')
          return {
            error:
              'Lượt này đang tìm sản phẩm trực tiếp. Không tạo lại công thức đã lưu cho mục tiêu khác.',
          }
        if (!run.recipe) return { error: 'Chưa có danh sách nguyên liệu.' }
        const recipe = run.recipe
        const selection = new Map(
          recipe.ingredients.map((row) => [
            row.id,
            run.selected.get(row.id)?.slice(0, 1) ?? run.candidates.get(row.id) ?? null,
          ]),
        )
        const proposal = await createRecipeProposal(recipe, {
          scale,
          pantry,
          pantryAmounts,
          servings: null,
          selectionByIngredient: selection,
          alternativesByIngredient: run.candidates,
        })
        if (
          run.proposal &&
          JSON.stringify({ ...run.proposal, id: null }) ===
            JSON.stringify({ ...proposal, id: null })
        )
          return run.proposal
        run.recipeInputs = {
          scale: proposal.scale,
          pantry: proposal.pantry,
          pantryAmounts: proposal.pantryAmounts,
        }
        run.proposal = proposal
        run.emit({ type: 'recipe', proposal })
        return proposal
      },
    }),
  }
}
