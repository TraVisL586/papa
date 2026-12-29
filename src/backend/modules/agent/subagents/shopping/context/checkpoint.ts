import type { IngredientProgress, Run } from './shopping-context.ts'
import { uniqueCatalogProducts } from '../../../../shopping/abby.mjs'

/** Cached web evidence is visible only when that query was used in the current direct-agent turn. */
export function visibleMarket(run: Run) {
  return [...run.market]
    .filter(([key]) => !run.marketVisibleKeys || run.marketVisibleKeys.has(key))
    .map(([, batch]) => batch)
}

export function ingredientProgress(run: Run): IngredientProgress | null {
  if (!run.recipe || run.productScope === 'direct') return null
  return {
    recipeId: run.recipe.id,
    name: run.recipe.name,
    verified: run.recipe.verified,
    yield: run.recipe.yield,
    estimated: run.recipe.estimated,
    url: run.recipe.url,
    steps: run.recipe.steps,
    rows: run.recipe.ingredients.map((row, index) => {
      if (run.proposal?.rows[index]?.status === 'pantry')
        return { id: row.id, name: row.name, raw: row.raw, status: 'pantry', products: [] }
      const selected = run.selected.get(row.id)
      const candidates = run.candidates.get(row.id)
      const proposal = run.proposal?.rows[index]
      const planned = proposal?.product
      const status =
        proposal?.status === 'ready' || selected?.length
          ? 'found'
          : selected
            ? 'not_found'
            : candidates
              ? candidates.length
                ? 'candidate'
                : 'not_found'
              : 'pending'
      const products =
        selected?.length === 0
          ? []
          : uniqueCatalogProducts([
              ...(planned ? [planned] : []),
              ...(selected ?? []),
              ...(candidates ?? []),
            ])
      return {
        id: row.id,
        name: row.name,
        raw: row.raw,
        status,
        products: products.slice(0, 5).map((product, position) => ({
          ...product,
          candidate: status !== 'found' || position !== 0,
        })),
      }
    }),
  }
}

export function visibleCatalogProducts(run: Run) {
  const selected = run.selected.get('presented')
  const products = selected?.map((product) => run.products.get(product.id) ?? product) ?? [
    ...run.products.values(),
  ]
  return uniqueCatalogProducts(products).slice(0, 5)
}

export function publishProducts(run: Run) {
  run.emit({ type: 'ingredients', progress: ingredientProgress(run) })
  if (run.productScope !== 'recipe')
    run.emit({ type: 'products', products: visibleCatalogProducts(run) })
}

export function refreshProducts(run: Run) {
  run.products.clear()
  const pantry = new Set(
    run.recipe?.ingredients
      .filter((_, index) => run.proposal?.rows[index]?.status === 'pantry')
      .map((row) => row.id),
  )
  for (const [id, candidates] of run.candidates) {
    if (pantry.has(id)) continue
    const selected = run.selected.get(id)
    for (const product of selected ?? candidates) {
      const existing = run.products.get(product.id)
      if (!existing || existing.candidate)
        run.products.set(product.id, { ...product, candidate: !selected })
    }
  }
  for (const [id, selected] of run.selected) {
    if (pantry.has(id)) continue
    for (const product of selected) run.products.set(product.id, { ...product, candidate: false })
  }
}
