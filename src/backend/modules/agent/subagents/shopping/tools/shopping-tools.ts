import { tool } from 'ai'
import { z } from 'zod'
import { canonicalAbbySearchQuery } from '../../../../shopping/abby.mjs'
import { hasPantryIngredient, matchesRecipeIngredient } from '../../../../shopping/recipe-plan.mjs'
import { checkWalletBudget } from '../../../tools/check-wallet-budget.mjs'
import { checkCalendarFit, getCalendarLoader } from '../../../tools/check-calendar-fit.mjs'
import type { CartAdditionLine, Product, Run } from '../context/shopping-context.ts'
import { createShoppingEvidence } from '../context/shopping-evidence.ts'
import { ingredientProgress } from '../context/checkpoint.ts'
import { readMcpResult, withSourceTools } from '../mcp/client.ts'
import { createShoppingWorkflowTools } from './workflow-tools.ts'
import { createShoppingAdvice } from '../decisions/tool-advice.ts'

type SourceTools = Parameters<Parameters<typeof withSourceTools>[2]>[0]
const ids = z.array(z.number().int().positive()).min(1).max(20)
const purchaseQuote = z.object({
  rows: z.array(
    z.object({
      id: z.number(),
      product: z
        .object({
          sku: z.string().min(1),
          name: z.string(),
          price: z.number().finite().nonnegative().nullable(),
          online: z.boolean().nullable(),
          error: z.string().optional(),
        })
        .nullable(),
    }),
  ),
})

/** App-owned registry: source calls stay scoped; only recipe research invokes a child model. */
export function createDirectShoppingTools(run: Run, source: SourceTools) {
  const evidence = createShoppingEvidence(run)
  const workflows = createShoppingWorkflowTools(run)
  const pending = new Map<string, Promise<unknown>>()
  const advice = createShoppingAdvice(run)
  const catalogResult = (
    query: string,
    products: Product[],
    ingredientId?: string,
    cached = false,
    advise = true,
  ) => ({
    ingredientId,
    products,
    status: products.length ? 'found' : 'not_found',
    cached,
    ...(advise && { catalogAssessment: advice.catalog(query, products, ingredientId) }),
    ...(products.length
      ? {}
      : {
          next: 'Query này chưa có kết quả. Thử từ khóa loại hàng ngắn hơn hoặc đồng nghĩa rồi kiểm tên/quy cách; không suy ra hết hàng.',
        }),
  })
  let calls = 0
  let startedDirect = false
  let recipeForTurn = false
  const invalidateRecipe = () => {
    run.recipe = null
    run.proposal = null
    run.recipeInputs = undefined
    run.recipeBinding = undefined
    run.candidates.clear()
    run.selected.clear()
    run.ingredientKeys.clear()
    run.products.clear()
    run.market.clear()
    evidence.reset()
    run.emit({ type: 'products', products: [] })
    run.emit({ type: 'recipe', proposal: null })
    run.emit({ type: 'ingredients', progress: null })
    run.emit({ type: 'market', results: [] })
    run.artifactsChanged = true
  }
  const publish = () => {
    run.goalMessage = run.message.trim()
    evidence.publish()
  }
  const prepare = async (
    input: Parameters<NonNullable<typeof workflows.prepare_cart.execute>>[0],
  ) => {
    const previous = run.proposal
    const proposal = await workflows.prepare_cart.execute!(input, {
      toolCallId: crypto.randomUUID(),
      messages: [],
      abortSignal: run.signal,
    })
    if (run.proposal !== previous) publish()
    return proposal
  }
  const read = async (name: string, input: unknown) => {
    run.signal.throwIfAborted()
    if (++calls > 30)
      return {
        error: 'source_call_budget',
        next: 'Trả phần đã xác minh, không hứa tiếp tục chạy nền.',
      }
    const started = Date.now()
    try {
      const result = readMcpResult(
        await source[name].execute!(input, {
          toolCallId: crypto.randomUUID(),
          messages: [],
          abortSignal: run.signal,
        }),
      )
      run.signal.throwIfAborted()
      return result
    } finally {
      run.app.log.info(
        { agent: 'shopping', source: 'abby', tool: name, elapsedMs: Date.now() - started },
        'Shopping source completed',
      )
    }
  }
  const guarded = (name: string) => ({
    ...source[name],
    execute: async (input: unknown) => {
      const toolName =
        name === 'get_product_offers'
          ? 'get_product_details'
          : name === 'get_abby_branch_stock'
            ? 'get_branch_stock'
            : name
      const args = z
        .object({
          ids: ids.optional(),
          items: z.array(z.object({ id: z.number(), quantity: z.number() })).optional(),
          branch: z.string().optional(),
        })
        .passthrough()
        .parse(input)
      const requested = args.ids ?? args.items?.map((row) => row.id) ?? []
      if (!requested.length || !evidence.requireIds(requested))
        return {
          error: 'unknown_product_id',
          next: 'Tìm sản phẩm hoặc resolve tham chiếu trong hội thoại trước.',
        }
      const key = JSON.stringify([name, input])
      let result = pending.get(key)
      if (!result) {
        if (name === 'get_abby_branch_stock' || name === 'check_purchase_stock') {
          run.emit({ type: 'progress', message: 'Đang kiểm tra tồn kho theo chi nhánh Abby…' })
        } else {
          run.emit({
            type: 'progress',
            message: 'Đang đối chiếu giá và thông tin sản phẩm ở Abby…',
          })
        }
        result = read(name, input)
          .then((data) => {
            if (name === 'get_product_offers') evidence.update(data)
            if (name === 'get_abby_branch_stock')
              evidence.update(
                data.map((row: Partial<Product> & { id: number; status?: string }) =>
                  row.status === 'unknown'
                    ? {
                        id: row.id,
                        ...(args.branch
                          ? {
                              checkedStock: {
                                branch: args.branch,
                                outcome: 'unknown',
                                quantity: null,
                                label: 'Chưa xác minh',
                              },
                            }
                          : { branchChecks: [] }),
                      }
                    : row,
                ),
              )
            if (name === 'compare_product_offers') evidence.update(data.products ?? [])
            if (name === 'quote_purchase')
              evidence.update(
                (data.rows ?? []).map(
                  (row: { id: number; product?: Product }) =>
                    row.product ?? { id: row.id, error: 'source_missing' },
                ),
              )
            if (name === 'check_purchase_stock')
              evidence.update(
                (data.rows ?? []).map((row: { id: number; status: string; evidence: object }) => ({
                  id: row.id,
                  checkedStock:
                    row.status === 'unknown'
                      ? {
                          branch: args.branch,
                          outcome: 'unknown',
                          quantity: null,
                          label: 'Chưa xác minh',
                        }
                      : { ...row.evidence, outcome: row.status === 'enough' ? 'listed' : 'short' },
                })),
              )
            publish()
            if (name === 'get_abby_branch_stock' || name === 'check_purchase_stock') {
              run.emit({
                type: 'progress',
                message: 'Đã nhận dữ liệu tồn kho. Đang tổng hợp kết quả…',
              })
            }
            return data
          })
          .catch((error) => {
            run.signal.throwIfAborted()
            run.issues.push('abby_source_incomplete')
            if (name === 'get_abby_branch_stock') {
              evidence.update(
                requested.map((id) => ({
                  id,
                  ...(args.branch
                    ? {
                        checkedStock: {
                          branch: args.branch,
                          outcome: 'unknown',
                          quantity: null,
                          sourceError: true,
                        },
                      }
                    : { branchChecks: [] }),
                })),
              )
            } else if (
              name === 'get_product_offers' ||
              name === 'quote_purchase' ||
              name === 'compare_product_offers'
            ) {
              evidence.update(requested.map((id) => ({ id, error: 'source_unavailable' })))
            }
            publish()
            run.app.log.warn(
              { tool: name, errorName: error instanceof Error ? error.name : 'Error' },
              'Shopping source unavailable',
            )
            const failure = {
              error: 'source_unavailable',
              source: 'abby',
              tool: name,
              next: 'Chưa xác minh được, không phải hết hàng. Không dùng web để xác nhận tồn Abby.',
            }
            return failure
          })
        pending.set(key, result)
      }
      return result
    },
  })

  const searchProducts = async (
    {
      query,
      ingredientId,
      refresh = false,
    }: { query: string; ingredientId?: string; refresh?: boolean },
    show = true,
  ) => {
    if (
      run.recipe &&
      run.productScope !== 'direct' &&
      !run.recipe.ingredients.some((row) => row.id === ingredientId)
    ) {
      const exact = run.recipe.ingredients.filter(
        (row) =>
          [row.name, row.query].some(
            (value) => value.trim().toLocaleLowerCase() === query.trim().toLocaleLowerCase(),
          ) ||
          (ingredientId && row.name.toLocaleLowerCase() === ingredientId.toLocaleLowerCase()),
      )
      if (exact.length === 1) ingredientId = exact[0].id
    }
    if (recipeForTurn && !ingredientId)
      return {
        error: 'ingredient_id_required',
        ingredients: run.recipe?.ingredients,
        next: 'Lượt đang tìm nguyên liệu cho công thức vừa bàn giao. Gọi lại với ingredientId đúng trong danh sách; không chuyển thành mua hàng trực tiếp.',
      }
    if (ingredientId && !run.recipe?.ingredients.some((row) => row.id === ingredientId))
      return { error: 'unknown_ingredient_id', ingredients: run.recipe?.ingredients }
    const ingredient = run.recipe?.ingredients.find((row) => row.id === ingredientId)
    if (
      ingredient &&
      run.proposal &&
      run.proposal.rows[run.recipe!.ingredients.indexOf(ingredient)]?.status === 'pantry'
    ) {
      return { ingredientId, status: 'pantry', products: [] }
    }
    const key = ingredientId ?? 'catalog:' + query.toLocaleLowerCase()
    if (!ingredientId && !startedDirect) {
      run.activeGoal ??= { request: run.message, kind: 'direct' }
      if (!run.marketVisibleKeys?.size) run.emit({ type: 'market', results: [] })
      if (run.goalMessage !== run.message.trim()) {
        run.candidates.clear()
        run.selected.clear()
        run.ingredientKeys.clear()
        run.products.clear()
        run.market.clear()
      }
      run.productScope = 'direct'
      startedDirect = true
    }
    const identity = query.toLocaleLowerCase()
    if (!refresh && run.ingredientKeys.get(key) === identity && run.candidates.has(key))
      return catalogResult(query, run.candidates.get(key)!, ingredientId, true, show)
    const scope = run.activeGoal
    const recipeId = ingredientId ? run.recipe?.id : undefined
    const request = JSON.stringify(['search', scope, recipeId, key, identity, refresh])
    let result = pending.get(request)
    if (!result) {
      result = (async () => {
        if (!ingredientId) run.emit({ type: 'progress', message: `Đang tìm “${query}” ở Abby…` })
        try {
          let products: Product[] = run.catalog
            ? await run.catalog.search(query)
            : await read('search_abby_catalog', { query })
          if (!products.length) {
            const canonical = canonicalAbbySearchQuery(query)
            if (canonical && canonical.toLocaleLowerCase() !== query.trim().toLocaleLowerCase()) {
              products = run.catalog
                ? await run.catalog.search(canonical)
                : await read('search_abby_catalog', { query: canonical })
            }
          }
          run.signal.throwIfAborted()
          if (run.activeGoal !== scope || (ingredientId && run.recipe?.id !== recipeId))
            return { error: 'superseded_goal' }
          if (ingredient) {
            run.productScope = 'recipe'
            products = products.filter((product) => matchesRecipeIngredient(product, ingredient))
          }
          run.ingredientKeys.set(key, identity)
          run.candidates.set(key, products)
          run.selected.delete(key)
          for (const product of products) evidence.known.set(product.id, product)
          if (show) publish()
          return catalogResult(query, products, ingredientId, false, show)
        } catch {
          run.signal.throwIfAborted()
          run.issues.push('catalog_incomplete')
          const failure = {
            error: 'catalog_unavailable',
            ingredientId,
            next: 'Nguồn lỗi, chưa kết luận cửa hàng không bán hoặc hết hàng.',
          }
          return failure
        }
      })()
      pending.set(request, result)
    }
    return result
  }

  const quote = guarded('quote_purchase')
  const tools = {
    set_shopping_goal: tool({
      description:
        'Ghi nhớ mục tiêu người dùng khi bắt đầu mua hàng trực tiếp hoặc đổi mục tiêu. Không gọi lại cho câu tiếp lời như “tìm ở Abby đi”. Không thay đổi giỏ thật.',
      inputSchema: z.object({
        request: z.string().trim().min(1).max(1200),
        kind: z.enum(['recipe', 'direct']),
      }),
      execute: async (goal) => {
        if (run.activeGoal?.request !== goal.request || run.activeGoal?.kind !== goal.kind)
          invalidateRecipe()
        if (run.activeGoal?.request !== goal.request || run.activeGoal?.kind !== goal.kind)
          run.activeGoal = goal
        run.productScope = goal.kind
        return {
          activeGoal: goal,
          cartChanged: false,
          next:
            goal.kind === 'recipe' && !run.recipe
              ? 'Món mới chưa có công thức. Gọi research_recipe để chuẩn bị và tự tra Abby; không kết thúc bằng hỏi lại có muốn tìm không.'
              : 'Tiếp tục việc người dùng yêu cầu với dữ kiện hiện tại.',
        }
      },
    }),
    describe_capabilities: tool({
      description:
        'Đọc nguồn/tool đang được cấp trong lượt, phân biệt catalog/tồn Abby và web tham khảo. Không suy từ kết quả search ra toàn bộ catalog.',
      inputSchema: z.object({}),
      execute: async () => ({
        sources: {
          catalog: 'abby',
          branchStockConnected: Boolean(run.readStock),
          web: 'reference_only',
          policy: 'not_configured',
        },
        readTools: [
          'search_products',
          'get_product_details',
          'get_branch_stock',
          'resolve_products',
          'get_cart',
          'compare_products',
          'quote_purchase',
          'check_purchase_stock',
          'search_market',
        ],
        proposalTools: ['research_recipe', 'prepare_cart', 'propose_cart_addition'],
        memoryTools: ['set_shopping_goal'],
        writes: [],
      }),
    }),
    search_products: tool({
      description:
        'Tìm sản phẩm Abby trực tiếp bằng tên/SKU/từ đồng nghĩa tiếng Việt. Trả ID, giá, quy cách và ứng viên; không cần công thức. Nếu tìm cho công thức thì truyền ingredientId đúng từ recipe hiện tại.',
      inputSchema: z.object({
        query: z.string().trim().min(1).max(80),
        ingredientId: z.string().max(80).optional(),
        refresh: z.boolean().optional(),
      }),
      execute: (input) => searchProducts(input),
    }),
    get_product_details: guarded('get_product_offers'),
    get_branch_stock: guarded('get_abby_branch_stock'),
    compare_products: guarded('compare_product_offers'),
    quote_purchase: quote,
    propose_cart_addition: tool({
      description:
        'Khi người dùng muốn thêm sản phẩm vào giỏ PAPA, chuẩn bị thẻ để họ xác nhận. Chỉ dùng ID Abby đã tra hoặc vừa giải tham chiếu, đúng số lượng. Nếu chưa biết sản phẩm nào, hỏi rõ. Tool không cập nhật giỏ.',
      inputSchema: z.object({
        items: z
          .array(
            z.object({
              id: z.number().int().positive(),
              quantity: z.number().int().min(1).max(30),
            }),
          )
          .min(1)
          .max(10),
      }),
      execute: async ({ items }) => {
        if (new Set(items.map((item) => item.id)).size !== items.length)
          return { error: 'duplicate_product', next: 'Gộp số lượng cho cùng một sản phẩm.' }
        const selected = new Map(items.map(({ id }) => [id, evidence.known.get(id)?.sku]))
        const result = await quote.execute({ items })
        if (result && typeof result === 'object' && 'error' in result) return result
        const parsed = purchaseQuote.safeParse(result)
        if (!parsed.success)
          return { error: 'quote_unavailable', next: 'Chưa đọc được tạm tính Abby.' }
        const lines: CartAdditionLine[] = []
        for (const { id, quantity } of items) {
          const product = parsed.data.rows.find((row) => row.id === id)?.product
          if (
            !product ||
            product.error ||
            product.sku !== selected.get(id) ||
            product.price == null ||
            product.online !== true
          ) {
            return {
              error: 'unconfirmed_offer',
              next: 'Báo món chưa xác minh giá hoặc tình trạng bán online. Hỏi người dùng chọn lại khi cần.',
            }
          }
          lines.push({ id, quantity, sku: product.sku, name: product.name, price: product.price })
        }
        run.cartAddition = lines
        return {
          items: lines,
          cartChanged: false,
          next: 'Mời người dùng xác nhận trên thẻ thêm vào giỏ.',
        }
      },
    }),
    check_purchase_stock: guarded('check_purchase_stock'),
    resolve_products: tool({
      description:
        'Giải tham chiếu tới thẻ đã hiện trong đúng hội thoại, như cái đầu tiên hoặc tên/SKU. Không tìm hàng mới; nhiều kết quả phải hỏi rõ.',
      inputSchema: z.object({
        ordinal: z.number().int().positive().max(100).optional(),
        id: z.number().int().positive().optional(),
        name: z.string().trim().min(1).max(160).optional(),
      }),
      execute: async ({ ordinal, id, name }) => {
        const shown =
          run.productScope === 'recipe' && !ordinal
            ? [...run.products.values()]
            : evidence.presented()
        const matches = shown.filter(
          (product, index) =>
            (!ordinal || index === ordinal - 1) &&
            (!id || product.id === id) &&
            (!name ||
              [product.name, product.sku].some(
                (value) => value.trim().toLocaleLowerCase() === name.toLocaleLowerCase(),
              )),
        )
        if (!ordinal && !id && !name)
          return { status: 'ambiguous', next: 'Nêu thẻ/tên cần tham chiếu.' }
        return {
          status: matches.length === 1 ? 'resolved' : matches.length ? 'ambiguous' : 'not_found',
          products: matches,
          next:
            matches.length === 1
              ? 'Dùng ID từ kết quả để đọc dữ kiện.'
              : 'Hỏi rõ thẻ nào, không đoán một mặt hàng khác.',
        }
      },
    }),
    present_products: tool({
      description:
        'Chọn và hiện thẻ từ ID đã tra hoặc resolve. productIds rỗng cho nguyên liệu đã tra nhưng không tìm thấy lựa chọn phù hợp. Không thêm giỏ thật.',
      inputSchema: z.object({
        selections: z
          .array(
            z.object({
              ingredientId: z.string().max(80).optional(),
              productIds: z.array(z.number().int().positive()).max(5),
            }),
          )
          .min(1)
          .max(24),
      }),
      execute: async ({ selections }) => {
        for (const row of selections) {
          if (!evidence.requireIds(row.productIds)) return { error: 'unknown_product_id' }
          if (row.ingredientId && !run.candidates.has(row.ingredientId))
            return {
              error: 'unsearched_ingredient',
              next: 'Chưa tra nguyên liệu này; chỉ đánh dấu không tìm thấy sau khi đã đọc catalog.',
            }
          if (
            row.ingredientId &&
            (!run.recipe?.ingredients.some((item) => item.id === row.ingredientId) ||
              row.productIds.some(
                (id) =>
                  !run.candidates.get(row.ingredientId!)?.some((product) => product.id === id),
              ))
          )
            return { error: 'wrong_ingredient_evidence' }
        }
        if (selections.every((row) => !row.ingredientId)) {
          run.productScope = 'direct'
          run.candidates.clear()
          run.selected.clear()
        }
        for (const row of selections.filter((row) => row.ingredientId))
          run.selected.set(
            row.ingredientId!,
            row.productIds.map((id) => evidence.known.get(id)!),
          )
        const directIds = [
          ...new Set(
            selections.filter((row) => !row.ingredientId).flatMap((row) => row.productIds),
          ),
        ]
        if (directIds.length)
          run.selected.set(
            'presented',
            directIds.map((id) => evidence.known.get(id)!),
          )
        publish()
        if (selections.some((row) => row.ingredientId) && run.recipe) {
          const current = run.recipeInputs
          const input = {
            scale: current?.scale ?? 1,
            pantry: current?.pantry ?? [],
            pantryAmounts: z
              .array(
                z.object({
                  ingredientId: z.string(),
                  amount: z.number().nonnegative(),
                  unit: z.enum(['g', 'ml', 'piece', 'unknown']),
                }),
              )
              .parse(current?.pantryAmounts ?? []),
          }
          await prepare(input)
        }
        return evidence.snapshot()
      },
    }),
    get_cart: tool({
      description:
        'Đọc giỏ đã xác nhận của đúng phiên. Đặt includeSpend=true khi hỏi có đủ tiền, có vượt ngân sách hay ảnh hưởng hóa đơn trong 7 ngày. Không ghi giỏ.',
      inputSchema: z.object({ includeSpend: z.boolean().optional() }),
      execute: async ({ includeSpend }) => ({
        items: run.context.cart ?? [],
        isEmpty: !run.context.cart?.length,
        itemCount: run.context.cart?.length ?? 0,
        cartChanged: false,
        ...(includeSpend && { spend: (await run.context.readCartSpend?.()) ?? null }),
      }),
    }),
    check_wallet_budget: tool({
      description:
        'Đối chiếu khoản mua dự kiến với ví thử, hóa đơn và dự báo khoản lặp 7 ngày từ lịch sử. Giỏ đã xác nhận dùng get_cart với includeSpend=true.',
      inputSchema: z.object({
        itemCostVnd: z.number().int().nonnegative().optional(),
        budgetCapVnd: z.number().int().nonnegative().optional(),
      }),
      execute: async ({ itemCostVnd, budgetCapVnd }) => {
        const cartItems = Array.isArray(run.context.cart)
          ? (run.context.cart as Array<{ price?: unknown; quantity?: unknown }>)
          : []
        const cartTotal =
          cartItems.length > 0 &&
          cartItems.every(
            (i) => Number.isSafeInteger(i?.price) && Number.isSafeInteger(i?.quantity),
          )
            ? cartItems.reduce((sum, i) => sum + Number(i.price) * Number(i.quantity), 0)
            : null
        const cost =
          itemCostVnd ??
          (typeof run.proposal?.subtotal === 'number' ? run.proposal.subtotal : cartTotal)
        const result = await checkWalletBudget({
          pool: run.context.pool,
          ownerId: run.context.ownerId,
          itemCostVnd: cost,
          budgetCapVnd: budgetCapVnd ?? null,
          includeRecurring: true,
        })
        return {
          available: result.available,
          balanceVnd: result.balanceVnd,
          bills7dVnd: result.bills7dVnd,
          dueBills: result.dueBills.map((b) => ({
            label: b.label,
            amountVnd: b.amountVnd,
            dueDate: b.dueDate,
            status: b.status,
          })),
          availableVnd: result.availableVnd,
          itemCostVnd: result.itemCostVnd,
          budgetCapVnd: result.budgetCapVnd,
          remainingAfterSpendVnd: result.remainingAfterSpendVnd,
          remainingAfterBillsVnd: result.remainingAfterBillsVnd,
          verdict: result.verdict,
          shortfallVnd: result.shortfallVnd,
          affordable: result.affordable,
          historyProjection: result.historyProjection,
        }
      },
    }),
    check_calendar_fit: tool({
      description:
        'Kiểm tra lịch hẹn cá nhân sắp tới xem việc ghé mua hàng (khoảng detourMinutes phút) có làm trễ giờ hẹn hay không.',
      inputSchema: z.object({
        detourMinutes: z.number().int().min(5).max(120).optional(),
      }),
      execute: async ({ detourMinutes }) =>
        checkCalendarFit({
          pool: run.context.pool,
          recipient: run.context.ownerId,
          detourMinutes: detourMinutes ?? 25,
          loadLiveCalendar: getCalendarLoader(run.app),
        }),
    }),
    research_recipe: tool({
      description:
        'Chuẩn bị công thức và đề xuất giỏ từ các nguyên liệu còn thiếu. Truyền scale là số mẻ và pantry là tên các nguyên liệu người dùng đã nói có đủ. lookupProducts=false khi chỉ cần công thức hoặc chưa rõ dị ứng.',
      inputSchema: z.object({
        task: z.string().trim().min(1).max(1800),
        lookupProducts: z.boolean().optional(),
        scale: z.number().positive().max(30).optional(),
        pantry: z.array(z.string().max(80)).max(24).optional(),
      }),
      execute: async ({ task, lookupProducts = true, scale, pantry }) => {
        recipeForTurn = true
        const binding = run.recipeBinding
        const cached = Boolean(
          run.recipe &&
          binding &&
          binding.recipeId === run.recipe.id &&
          binding.goal === run.activeGoal?.request &&
          binding.task === task,
        )
        let result
        if (cached) result = { recipe: run.recipe, cached: true }
        else {
          run.emit({
            type: 'progress',
            message: 'Đang đối chiếu công thức và định lượng nguyên liệu…',
          })
          invalidateRecipe()
          run.activeGoal = { request: run.message.trim(), kind: 'recipe' }
          run.productScope = 'recipe'
          const goal = run.activeGoal
          result = await workflows.research_recipe.execute!(
            { task },
            { toolCallId: crypto.randomUUID(), messages: [], abortSignal: run.signal },
          )
          run.signal.throwIfAborted()
          if (run.activeGoal !== goal) return { error: 'superseded_goal' }
          if (run.recipe?.id) {
            run.recipeBinding = { goal: goal.request, task, recipeId: run.recipe.id }
            run.goalMessage = run.message.trim()
          }
        }
        // Reading shopping sources is already authorized by a preparation request.
        // A bounded pool avoids a second permission turn and a burst of 24 source calls.
        if (lookupProducts && run.recipe) {
          run.emit({ type: 'progress', message: 'Đang tìm nguyên liệu trong công thức ở Abby…' })
          const recipe = run.recipe
          const pantryNames = [
            ...new Set([
              ...(pantry ?? run.recipeInputs?.pantry ?? []),
              ...('pantry' in result && Array.isArray(result.pantry) ? result.pantry : []),
            ]),
          ]
          let index = 0
          await Promise.all(
            Array.from({ length: Math.min(4, recipe.ingredients.length) }, async () => {
              while (
                index < recipe.ingredients.length &&
                run.recipe === recipe &&
                !run.signal.aborted
              ) {
                const row = recipe.ingredients[index++]
                if (
                  run.selected.has(row.id) ||
                  hasPantryIngredient(row, pantryNames, run.recipeInputs?.pantryAmounts)
                )
                  continue
                if (run.deadline - Date.now() < 2000) {
                  run.issues.push('catalog_incomplete')
                  break
                }
                await searchProducts({ query: row.query, ingredientId: row.id }, false)
              }
            }),
          )
          run.signal.throwIfAborted()
          await prepare({ scale, pantry: pantryNames })
        }
        const output = {
          ...result,
          recipe: run.recipe,
          ingredients: ingredientProgress(run),
          lookupProducts,
          proposal: run.proposal,
          next: lookupProducts
            ? 'Dùng đề xuất đã tính để trả lời. Chỉ tra thêm hoặc tính lại nếu còn thiếu dữ kiện cần cho yêu cầu.'
            : 'Người dùng chỉ cần công thức; không tra catalog.',
        }
        return output
      },
    }),
    prepare_cart: {
      ...workflows.prepare_cart,
      execute: async (input: Parameters<typeof prepare>[0]) => {
        if (run.recipe) run.productScope = 'recipe'
        return prepare(input)
      },
    },
    search_market: {
      ...workflows.search_market,
      execute: async (input: {
        query: string
        area?: string
        purpose: 'products' | 'stores' | 'ideas'
        refresh?: boolean
      }) => {
        run.marketVisibleKeys?.add(
          JSON.stringify([
            input.purpose,
            input.query.toLocaleLowerCase(),
            input.area?.toLocaleLowerCase() ?? '',
          ]),
        )
        run.artifactsChanged = true
        return workflows.search_market.execute!(input, {
          toolCallId: crypto.randomUUID(),
          messages: [],
          abortSignal: run.signal,
        })
      },
    },
    get_evidence: tool({
      description:
        'Đọc snapshot có cấu trúc đang dùng chung với GUI: sản phẩm, tồn, công thức, proposal, nguồn web và lỗi. Không suy từ bản tóm tắt mất trường dữ kiện.',
      inputSchema: z.object({}),
      execute: async () => evidence.snapshot(),
    }),
  }
  return { tools, evidence, advice: advice.ready }
}
