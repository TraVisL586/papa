import { GenerativeWidgetSchema } from '../../../../../shared/generative-ui.ts'

const text = (value, limit, fallback = '') =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : fallback
const money = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null)
const links = (value) =>
  typeof value === 'string' &&
  value.length <= 1000 &&
  /^https?:\/\//i.test(value) &&
  URL.canParse(value)
    ? value
    : null
const imageUrl = (value) =>
  typeof value === 'string' && /^https:\/\//i.test(value) ? (links(value) ?? undefined) : undefined
const date = (value) =>
  value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null
const productLink = (product) => ({
  name: text(product.name, 200, 'Sản phẩm Abby'),
  url: links(product.url),
})
const number = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 })
const recipeStatuses = {
  ready: 'Có hàng online',
  pantry: 'Đã có ở nhà',
  unavailable: 'Chưa đọc được danh mục Abby',
  missing: 'Chưa tìm thấy sản phẩm phù hợp ở Abby',
  unconfirmed: 'Chưa xác minh được lượng mua hoặc tồn online',
  found: 'Đã tìm thấy sản phẩm Abby',
  candidate: 'Gợi ý từ danh mục Abby',
  not_found: 'Chưa tìm thấy sản phẩm phù hợp ở Abby',
  pending: 'Chưa đối chiếu danh mục Abby',
}

function plannerData(recipe, ingredients, fetchedAt) {
  const proposal = Array.isArray(recipe?.rows) ? recipe : undefined
  const plan = proposal ?? ingredients ?? recipe
  const rows = plan.rows ?? []
  const items = new Map()
  for (const row of rows) {
    const product = row.product
    if (
      row.status !== 'ready' ||
      !product?.sku?.trim() ||
      !Number.isSafeInteger(product.id) ||
      product.id <= 0 ||
      !Number.isSafeInteger(row.quantity) ||
      row.quantity <= 0
    )
      continue
    const previous = items.get(product.id)
    const unitPriceVnd = money(product.price)
    const subtotal =
      money(row.subtotal) ?? (unitPriceVnd === null ? null : money(unitPriceVnd * row.quantity))
    items.set(product.id, {
      id: product.id,
      sku: text(product.sku, 40),
      name: productLink(product).name,
      quantity: (previous?.quantity ?? 0) + row.quantity,
      unitPriceVnd,
      lineTotalVnd:
        subtotal === null || previous?.lineTotalVnd === null
          ? null
          : money((previous?.lineTotalVnd ?? 0) + subtotal),
      stockOutcome: 'unknown',
      stockQuantity: null,
      missingQuantity: null,
      stockLabel: 'Có hàng online · Chưa xác minh tại chi nhánh',
      productUrl: links(product.url),
      imageUrl: imageUrl(product.image),
    })
  }
  const servings = proposal?.servings
  const scale = recipe?.scale
  const alternative = proposal?.alternative
  return {
    dish: text(plan.name, 160, 'Phương án nguyên liệu'),
    count: proposal?.unknownScale ? null : servings > 0 ? servings : scale > 0 ? scale : null,
    unit: servings > 0 ? 'phần' : 'mẻ',
    pantryExcluded: rows
      .filter((row) => row.status === 'pantry')
      .slice(0, 12)
      .map((row) => text(row.name, 80, 'Nguyên liệu')),
    branch: null,
    stockSource: 'live',
    recipeUrl: links(plan.url),
    recipeYield: text(plan.yield, 160),
    unverified: plan.verified === false,
    ingredients: rows.slice(0, 40).map((row) => {
      const product = row.product ?? row.products?.[0]
      const options = row.otherProducts ?? row.products?.slice(1) ?? []
      const unit = row.unit === 'piece' ? 'đơn vị' : (row.unit ?? '')
      const amount = Number.isFinite(row.amount) ? `${number.format(row.amount)} ${unit}` : row.raw
      const shortage =
        row.pantryAmount > 0 && row.missingAmount > 0
          ? ` · Còn thiếu ${number.format(row.missingAmount)} ${unit}`
          : ''
      return {
        name: text(row.name, 200, 'Nguyên liệu'),
        amount: text(amount ? amount + shortage : '', 240),
        status: recipeStatuses[row.status] ?? recipeStatuses.pending,
        ...(product && { product: productLink(product) }),
        alternatives: options.slice(0, 4).map(productLink),
      }
    }),
    steps: (plan.steps ?? [])
      .slice(0, 20)
      .map((step) => text(step, 1000))
      .filter(Boolean),
    assumptions: (plan.assumptions ?? [])
      .slice(0, 12)
      .map((item) => text(item, 500))
      .filter(Boolean),
    items: [...items.values()].filter((item) => item.quantity <= 99).slice(0, 25),
    merchandiseTotalVnd: items.size ? money(proposal?.subtotal) : null,
    estimated: plan.estimated === true,
    budgetCapVnd: null,
    alternatives: alternative
      ? [
          {
            proposalId: text(proposal.id, 90, 'recipe-alternative'),
            kind: 'recipe',
            branch: null,
            totalVnd: null,
            summary: text(
              alternative.explanation,
              240,
              text(alternative.name, 200, 'Công thức thay thế'),
            ),
            url: links(alternative.url),
          },
        ]
      : [],
    watch: null,
    fetchedAt,
  }
}

function stockRows(product) {
  const checks = product.branchChecks?.length
    ? product.branchChecks
    : product.checkedStock
      ? [product.checkedStock]
      : []
  if (checks.length)
    return checks.slice(0, 40).map((check) => ({
      branch: text(check.branch, 120) || null,
      label: check.sourceError
        ? 'Chưa đọc được dữ liệu tồn'
        : check.outcome === 'unknown'
          ? 'Chưa xác minh được tồn'
          : check.quantity === 0
            ? 'Hết hàng'
            : check.quantity > 0
              ? `Còn ${check.quantity} gói`
              : text(check.label, 240, 'Chưa rõ tồn'),
      source: check.source === 'test' ? 'simulated' : 'live',
    }))
  if (product.stock?.branches?.length)
    return product.stock.branches.slice(0, 40).map((branch) => ({
      branch: text(branch.name, 120) || null,
      label: text(branch.label, 240, 'Chưa rõ tồn'),
      source: 'live',
    }))
  return product.stock
    ? [
        {
          branch: null,
          label:
            product.stock.reason === 'SOURCE_UNAVAILABLE'
              ? 'Chưa đọc được bảng tồn chi nhánh'
              : 'Chưa xác minh được tồn ở chi nhánh cần tra',
          source: 'live',
        },
      ]
    : []
}

function suggestionsData({ products, market, cartAddition }) {
  const catalog = new Map()
  const proposed = new Map()
  const key = (product) => product.sku?.toUpperCase() || product.id
  for (const item of cartAddition?.items ?? []) {
    catalog.set(key(item), item)
    proposed.set(key(item), item.quantity)
  }
  for (const product of products ?? [])
    catalog.set(key(product), { ...catalog.get(key(product)), ...product })
  return {
    products: [...catalog].slice(0, 25).map(([sku, product]) => ({
      ...productLink(product),
      sku: text(product.sku, 80),
      priceVnd: money(product.price),
      imageUrl: imageUrl(product.image),
      online: typeof product.online === 'boolean' ? product.online : null,
      proposedQuantity: proposed.get(sku) ?? null,
      stock: stockRows(product),
      stockUpdatedAt: date(product.checkedStock?.updatedAt ?? product.stock?.updatedAt),
    })),
    market: (market ?? []).slice(0, 6).map((batch) => ({
      query: text(batch.query, 240, 'Nguồn tham khảo'),
      area: text(batch.area, 160) || undefined,
      purpose: batch.purpose,
      status: batch.status,
      readAt: date(batch.readAt),
      items: (batch.items ?? []).slice(0, 8).flatMap((item) => {
        const url = links(item.url)
        return url
          ? [
              {
                name: text(item.title, 200, 'Nguồn web'),
                url,
                description: text(item.description, 600),
              },
            ]
          : []
      }),
    })),
  }
}

export function addShoppingWidgetImages(widgets, preview) {
  if (!widgets?.some((widget) => widget.domain === 'shopping') || !preview) return widgets
  const imagesBySku = new Map()
  const products = [
    ...(preview.products ?? []),
    ...(preview.recipe?.rows ?? []).flatMap((row) => (row.product ? [row.product] : [])),
  ]
  for (const product of products) {
    const image = imageUrl(product.image)
    if (product.sku && image) imagesBySku.set(product.sku.toUpperCase(), image)
  }
  if (!imagesBySku.size) return widgets
  const fillImage = (item) => {
    const image = imagesBySku.get(item.sku.toUpperCase())
    return item.imageUrl || !image ? item : { ...item, imageUrl: image }
  }
  return widgets.map((widget) => {
    if (widget.type === 'shopping.cart_planner')
      return { ...widget, data: { ...widget.data, items: widget.data.items.map(fillImage) } }
    if (widget.type === 'shopping.product_suggestions')
      return { ...widget, data: { ...widget.data, products: widget.data.products.map(fillImage) } }
    return widget
  })
}

export function addShoppingTurnLinks(widgets, conversationId, turnId) {
  const href = '/mua-sam?' + new URLSearchParams({ conversation: conversationId, turn: turnId })
  return widgets?.map((widget) => {
    if (widget.domain !== 'shopping' || !widget.hitlActions?.length) return widget
    return {
      ...widget,
      hitlActions: widget.hitlActions.map((action) =>
        action.kind === 'navigate' &&
        !action.external &&
        (action.href === '/mua-sam' || action.href.startsWith('/mua-sam?'))
          ? { ...action, href }
          : action,
      ),
    }
  })
}

export function shoppingWidgets(preview, { id, conversationId, fetchedAt }) {
  if (!preview) return []
  const widgets = []
  const navigate = {
    id: 'open-shopping',
    kind: 'navigate',
    label: 'Mở Mua sắm',
    icon: 'bag',
    variant: 'secondary',
    href: '/mua-sam?conversation=' + encodeURIComponent(conversationId),
  }
  const base = { domain: 'shopping', source: 'live', version: money(preview.revision) ?? 0 }
  const add = (widget) => {
    const parsed = GenerativeWidgetSchema.safeParse(widget)
    if (parsed.success) widgets.push(parsed.data)
  }
  if (preview.recipe || preview.ingredients) {
    const data = plannerData(
      preview.recipe,
      preview.ingredients,
      date(fetchedAt) ?? new Date().toISOString(),
    )
    add({
      ...base,
      id: 'shopping-plan:' + id,
      type: 'shopping.cart_planner',
      title: data.dish.slice(0, 120),
      sourceDetail: 'Danh mục Abby',
      data,
      hitlActions: [
        navigate,
        {
          id: 'review-plan',
          kind: 'chat_prompt',
          label: 'Kiểm tra lại phương án',
          variant: 'ghost',
          mode: 'prefill',
          prompt: 'Kiểm tra lại giá và tồn Abby cho phương án ' + data.dish,
        },
      ],
    })
  }
  const data = suggestionsData(preview)
  if (data.products.length || data.market.length)
    add({
      ...base,
      id: 'shopping-items:' + id,
      type: 'shopping.product_suggestions',
      title: preview.cartAddition
        ? 'Sản phẩm đề xuất cho giỏ Abby'
        : data.products.length
          ? 'Kết quả tra sản phẩm Abby'
          : 'Nguồn tham khảo bên ngoài',
      sourceDetail: data.products.length ? 'Danh mục Abby' : 'Kết quả tìm kiếm web',
      data,
      source:
        data.products.length &&
        data.products.every(
          (product) =>
            product.stock.length && product.stock.every((stock) => stock.source === 'simulated'),
        )
          ? 'simulated'
          : 'live',
      hitlActions: [
        ...(widgets.length ? [] : [navigate]),
        ...(data.products.length
          ? [
              {
                id: 'change-branch',
                kind: 'chat_prompt',
                label: 'Tra ở chi nhánh khác',
                variant: 'ghost',
                mode: 'prefill',
                prompt: 'Kiểm tra tồn Abby cho các sản phẩm vừa tra ở chi nhánh ',
              },
            ]
          : []),
      ],
    })
  return widgets
}
