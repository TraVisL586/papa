import { normalize } from './abby.mjs'

export function purchaseItems(items) {
  const quantities = new Map()
  for (const { id, quantity } of items) quantities.set(id, (quantities.get(id) ?? 0) + quantity)
  return [...quantities].map(([id, quantity]) => ({ id, quantity }))
}

export function quotePurchase(items, products, budget) {
  const rows = purchaseItems(items).map((item) => {
    const product = products.find((row) => row.id === item.id)
    const knownPrice = Number.isFinite(product?.price) && product.price >= 0
    return {
      ...item,
      product: product ?? null,
      status: knownPrice ? 'priced' : 'unknown_price',
      lineTotal: knownPrice ? product.price * item.quantity : null,
    }
  })
  const subtotal = rows.reduce((sum, row) => sum + (row.lineTotal ?? 0), 0)
  const complete = rows.every((row) => row.status === 'priced')
  const budgetStatus =
    budget === undefined
      ? 'not_set'
      : subtotal > budget
        ? 'over'
        : !complete
          ? 'unknown'
          : 'within_items_only'
  return {
    rows,
    subtotal,
    complete,
    budget: budget ?? null,
    budgetStatus,
    overBy: budget !== undefined && subtotal > budget ? subtotal - budget : null,
    shippingFee: null,
    finalTotal: null,
    currency: 'VND',
    cartChanged: false,
    readAt: new Date().toISOString(),
    limitation:
      'Chỉ tạm tính tiền hàng đã có giá. Chưa xác minh đủ tồn, phí giao hay tổng thanh toán; chưa thêm giỏ.',
  }
}

export function checkPurchaseStock(items, products, evidence, branch) {
  const rows = purchaseItems(items).map((item) => {
    const product = products.find((row) => row.id === item.id)
    const check = evidence.find((row) => row.id === item.id)?.checkedStock
    const branchName = (value) =>
      typeof value === 'string'
        ? normalize(value)
            .replace(/^abby\s+/, '')
            .trim()
        : ''
    const matchingBranch =
      Boolean(branchName(check?.branch)) && branchName(check?.branch) === branchName(branch)
    const known =
      Boolean(product && !product.error) &&
      matchingBranch &&
      !check?.sourceError &&
      check?.outcome !== 'unknown' &&
      Number.isFinite(check?.quantity) &&
      check.quantity >= 0
    const available = known ? check.quantity : null
    return {
      ...item,
      name: product?.name ?? null,
      sku: product?.sku ?? null,
      evidence: check ?? null,
      available,
      missing: known ? Math.max(0, item.quantity - available) : null,
      status: !known ? 'unknown' : available >= item.quantity ? 'enough' : 'short',
    }
  })
  return {
    branch,
    rows,
    outcome: rows.some((row) => row.status === 'short')
      ? 'short'
      : rows.every((row) => row.status === 'enough')
        ? 'enough'
        : 'unknown',
    cartChanged: false,
    readAt: new Date().toISOString(),
    limitation:
      'Theo dữ kiện tồn tại lần đọc, không giữ chỗ hoặc đặt hàng. Tồn online không thay tồn chi nhánh.',
  }
}
