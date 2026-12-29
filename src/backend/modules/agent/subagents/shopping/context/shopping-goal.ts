import type { Run } from './shopping-context.ts'

/** Progress is derived from source reads and selections, never a model's claim of completion. */
export function shoppingGoal(run: Run) {
  const recipe = run.activeGoal?.kind === 'direct' ? null : run.recipe
  return {
    activeGoal: run.activeGoal ?? { request: run.message, kind: run.recipe ? 'recipe' : 'direct' },
    recipe: recipe ? { id: recipe.id, name: recipe.name, yield: recipe.yield } : null,
    scale: recipe ? (run.proposal?.scale ?? 1) : 1,
    pantry: recipe ? (run.proposal?.pantry ?? []) : [],
    ingredients: (recipe?.ingredients ?? []).map((row, index) => {
      const selected = run.selected.get(row.id)
      const candidates = run.candidates.get(row.id)
      const pantry =
        recipe?.id &&
        run.proposal?.recipe.id === recipe.id &&
        run.proposal.rows[index]?.status === 'pantry'
      return {
        ...row,
        status: pantry
          ? 'pantry'
          : selected
            ? selected.length
              ? 'selected'
              : 'no_match'
            : candidates
              ? candidates.length
                ? 'needs_review'
                : 'no_match'
              : 'unsearched',
        selectedProductIds: (selected ?? []).map((product) => product.id),
      }
    }),
  }
}
