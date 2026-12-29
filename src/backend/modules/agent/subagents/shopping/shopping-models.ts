import { modelFromEnvironment } from '../../harness/ai-provider.ts'
import type { Run } from './context/shopping-context.ts'

const modelKeys = {
  main: 'PAPA_SHOPPING_MAIN_MODEL',
  shopping: 'PAPA_SHOPPING_MODEL',
  recipe: 'PAPA_SHOPPING_RECIPE_MODEL',
  product: 'PAPA_SHOPPING_PRODUCT_MODEL',
} as const

export function shoppingModel(run: Run, role: keyof typeof modelKeys) {
  const env = run.modelEnvironment ?? process.env
  return (run.models[role] ??= modelFromEnvironment(env, env[modelKeys[role]]?.trim() || undefined))
}
