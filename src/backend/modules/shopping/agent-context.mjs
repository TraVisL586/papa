const fact = (value, source) => ({ value, source })

export function shoppingAgentContext({ state, view, stockSource }) {
  const plan = view.sourceUnavailable ? null : view.plan
  const items = [...(plan?.items ?? []), ...(view.catalogItems ?? [])].map(
    ({ id, name, sku, price, quantity }) => ({ id, name, sku, price, quantity }),
  )
  const missingFacts = []
  if (!state.dish) missingFacts.push('dish')
  if (plan?.total == null) missingFacts.push('merchandiseVnd')
  if (state.branch && (!plan?.branch || plan.branch.outcome === 'unknown'))
    missingFacts.push('inventory')

  return {
    caseVersion: view.revision,
    facts: {
      cartState: fact(state, 'session'),
      ...(items.length && { cartItems: fact(items, 'abby') }),
      ...(plan?.branch && {
        inventory: fact(plan.branch, stockSource === 'test' ? 'simulated' : 'abby'),
      }),
    },
    recentMessages: (view.history ?? []).map(({ role, text, results, recipe }) => ({
      role,
      text,
      products: results?.map(({ id, name, sku }) => ({ id, name, sku })),
      ...(recipe && {
        recipe: {
          name: recipe.name,
          constraints: recipe.constraints,
          verified: recipe.verified,
          ingredients: recipe.rows.map((row) => ({
            name: row.name,
            status: row.status,
            product: row.product,
          })),
        },
      }),
    })),
    missingFacts,
  }
}
