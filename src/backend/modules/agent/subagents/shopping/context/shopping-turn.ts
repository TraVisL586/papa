import type { ModelMessage } from 'ai'
import type { FastifyInstance } from 'fastify'
import { agentBudget } from '../../../harness/budget.ts'
import { refreshProducts } from './checkpoint.ts'
import type { ChatEvent, Context, ProposalSummaryRow, Run } from './shopping-context.ts'
import { matchesRecipeIngredient } from '../../../../shopping/recipe-plan.mjs'

export function openShoppingTurn(
  app: FastifyInstance,
  message: string,
  context: Context,
  emit: (event: ChatEvent) => void,
  readStock?: Run['readStock'],
  cancel?: AbortSignal,
  options: Partial<
    Pick<
      Run,
      | 'models'
      | 'modelEnvironment'
      | 'catalog'
      | 'sources'
      | 'marketSearch'
      | 'catalogDecision'
      | 'toolDecision'
    >
  > = {},
) {
  const startedAt = Date.now()
  const { totalMs } = agentBudget()
  const deadline = Math.min(context.deadline ?? Infinity, startedAt + totalMs)
  const timeout = AbortSignal.timeout(Math.max(0, deadline - startedAt))
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout
  const saved =
    context.checkpoint?.recipeId === context.currentRecipe?.id ? context.checkpoint : null
  const recipe = context.currentRecipe ?? null
  const proposal = context.currentProposal ?? null
  const validRecipeProducts = (entries: NonNullable<typeof saved>['selected']) =>
    recipe && saved?.productScope !== 'direct'
      ? entries.flatMap(([id, products]) => {
          const ingredient = recipe.ingredients.find((row) => row.id === id)
          if (!ingredient) return []
          const matches = products.filter((product) => matchesRecipeIngredient(product, ingredient))
          return matches.length || !products.length
            ? [[id, matches] as [typeof id, typeof products]]
            : []
        })
      : entries
  const state: Run = {
    ...options,
    app,
    message,
    context,
    emit,
    readStock,
    signal,
    deadline,
    artifactsChanged: false,
    models: { ...options.models },
    issues: [],
    products: new Map(),
    recipe,
    proposal:
      proposal &&
      (!recipe ||
        proposal.rows.every(
          (row: ProposalSummaryRow, index: number) =>
            !row.product ||
            (recipe.ingredients[index] &&
              matchesRecipeIngredient(row.product, recipe.ingredients[index])),
        ))
        ? proposal
        : null,
    recipeInputs:
      saved?.recipeInputs ??
      (proposal
        ? { scale: proposal.scale, pantry: proposal.pantry, pantryAmounts: proposal.pantryAmounts }
        : undefined),
    goalMessage: saved?.goalMessage,
    productScope: saved?.productScope,
    recipeBinding: saved?.recipeBinding,
    activeGoal:
      saved?.activeGoal ??
      (context.currentRecipe
        ? { kind: 'recipe', request: saved?.goalMessage || context.currentRecipe.name }
        : undefined),
    ingredientKeys: new Map(saved?.ingredientKeys ?? []),
    candidates: new Map(validRecipeProducts(saved?.candidates ?? [])),
    selected: new Map(validRecipeProducts(saved?.selected ?? [])),
    market: new Map(saved?.market ?? []),
    marketPending: new Map(),
  }
  refreshProducts(state)

  const user: ModelMessage = { role: 'user', content: message }
  const checkpoint = () => ({
    activeGoal: state.activeGoal,
    recipeBinding: state.recipeBinding,
    recipeInputs: state.recipeInputs,
    recipeId: state.recipe?.id,
    goalMessage: state.goalMessage,
    productScope: state.productScope,
    ingredientKeys: [...state.ingredientKeys],
    candidates: [...state.candidates],
    selected: [...state.selected],
    market: [...state.market],
  })
  return { state, startedAt, saved, user, checkpoint }
}
