import type { Product, Run } from './shopping-context.ts'
import {
  ingredientProgress,
  publishProducts,
  refreshProducts,
  visibleCatalogProducts,
  visibleMarket,
} from './checkpoint.ts'

/** Turn-local evidence and references to products actually displayed in this conversation. */
export function createShoppingEvidence(run: Run) {
  const messages = run.context.recentMessages ?? []
  const last = [...messages]
    .reverse()
    .find((row): row is { role: string; results: Product[] } =>
      Boolean(
        row &&
        typeof row === 'object' &&
        'role' in row &&
        row.role === 'assistant' &&
        'results' in row &&
        Array.isArray(row.results) &&
        row.results.length,
      ),
    )
  let presented =
    run.productScope === 'recipe' ? [] : (run.context.checkpoint?.presented ?? last?.results ?? [])
  const known = new Map<number, Product>()
  for (const group of [...run.candidates.values(), ...run.selected.values(), presented]) {
    for (const product of group) known.set(product.id, product)
  }
  const requireIds = (ids: number[]) => ids.every((id) => known.has(id))
  const update = (rows: (Partial<Product> & { id: number; error?: string })[]) => {
    for (const row of rows) {
      const previous = known.get(row.id)
      if (!previous) continue
      const next = row.error ? { ...previous, price: null, online: null } : { ...previous, ...row }
      known.set(row.id, next)
      let attached = false
      for (const map of [run.candidates, run.selected])
        for (const [key, products] of map) {
          if (products.some((product) => product.id === row.id)) attached = true
          map.set(
            key,
            products.map((product) => (product.id === row.id ? next : product)),
          )
        }
      if (!attached) {
        run.productScope = 'direct'
        run.selected.set('resolved:' + row.id, [next])
      }
      presented = presented.map((product) => (product.id === row.id ? next : product))
    }
  }
  const publish = () => {
    run.artifactsChanged = true
    refreshProducts(run)
    publishProducts(run)
    presented = run.productScope === 'recipe' ? [] : visibleCatalogProducts(run)
  }
  return {
    known,
    requireIds,
    update,
    publish,
    reset: () => {
      known.clear()
      presented = []
    },
    presented: () => presented,
    snapshot: () => {
      const realCartCount = Array.isArray(run.context.cart) ? run.context.cart.length : 0
      return {
        realCartItemCount: realCartCount,
        cartNote:
          realCartCount > 0
            ? `Giỏ thật hiện có ${realCartCount} mặt hàng đã thêm.`
            : 'Giỏ thật hiện đang RỖNG (0 sản phẩm). products và proposal chỉ là ứng viên tra cứu hoặc đề xuất chưa thêm vào giỏ thật.',
        products: run.productScope === 'recipe' ? [] : visibleCatalogProducts(run),
        ...(run.productScope === 'recipe' && { ingredients: ingredientProgress(run) }),
        recipe: run.recipe,
        proposal: run.proposal,
        market: visibleMarket(run),
        issues: run.issues,
      }
    },
  }
}
