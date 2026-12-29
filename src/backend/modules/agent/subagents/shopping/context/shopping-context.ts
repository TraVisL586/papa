import type { LanguageModel, ModelMessage } from 'ai'
import type { FastifyInstance } from 'fastify'
import { createRecipeProposal } from '../../../../shopping/recipe-plan.mjs'
import type { CatalogDecision } from '../decisions/catalog-result.ts'
import type { ToolDecision } from '../decisions/tool-advice.ts'
import type { evaluateSpend } from '../../../../shopping/spend-check.mjs'

export type Product = {
  id: number
  sku: string
  name: string
  price: number | null
  online: boolean | null
  url: string
  image?: string | null
  pack?: number | null
  checkedStock?: unknown
  branchChecks?: unknown
  candidate?: boolean
}
export type CartAdditionLine = {
  id: number
  sku: string
  name: string
  price: number
  quantity: number
}
export type Ingredient = { id: string; name: string; query: string; raw?: string }
export type MarketInput = { query: string; area?: string; purpose: 'products' | 'stores' | 'ideas' }
export type MarketBatch = MarketInput & {
  status: 'found' | 'not_found' | 'unavailable'
  reason: string | null
  readAt: string
  items: {
    title: string
    url: string
    description: string
    source: 'web'
    price: null
    stock: 'unverified'
    distance: null
  }[]
}
export type Recipe = {
  id?: string
  name: string
  url: string
  yield: string
  verified: boolean
  estimated?: boolean
  steps?: string[]
  assumptions?: string[]
  ingredients: Ingredient[]
}
export type IngredientProgress = {
  recipeId?: string
  name: string
  verified: boolean
  yield?: string
  estimated?: boolean
  url?: string
  steps?: string[]
  rows: {
    id: string
    name: string
    raw?: string
    status: 'found' | 'candidate' | 'not_found' | 'pending' | 'pantry'
    products: Product[]
  }[]
}
export type Checkpoint = {
  recipeInputs?: Pick<Proposal, 'scale' | 'pantry' | 'pantryAmounts'>
  recipeBinding?: { goal: string; task: string; recipeId: string }
  activeGoal?: { request: string; kind: 'recipe' | 'direct' }
  presented?: Product[]
  recipeId?: string
  goalMessage?: string
  productScope?: 'recipe' | 'direct'
  ingredientKeys?: [string, string][]
  candidates: [string, Product[]][]
  selected: [string, Product[]][]
  market?: [string, MarketBatch][]
}
export type ChatEvent =
  | { type: 'progress'; message: string }
  | { type: 'text-delta'; text: string }
  | { type: 'products'; products: Product[] }
  | { type: 'recipe'; proposal: unknown }
  | { type: 'ingredients'; progress: IngredientProgress | null }
  | { type: 'market'; results: MarketBatch[] }
export type Proposal = Awaited<ReturnType<typeof createRecipeProposal>>
export type ProposalSummaryRow = {
  name: string
  amount: number | null
  unit: string | null
  status: string
  quantity?: number
  subtotal?: number
  leftover?: number
  reason?: string
  product?: { name: string; price: number | null }
}
export type Context = {
  deadline?: number
  previewOnly?: boolean
  pool?: unknown
  ownerId?: string
  adaptive?: { preferredBranch?: string; privateSkill?: string }
  preferences?: { allergies?: string[]; tastes?: string[]; equipment?: string[] }
  recentMessages?: unknown[]
  cart?: unknown[]
  readCartSpend?: () => Promise<ReturnType<typeof evaluateSpend> | null>
  state?: unknown
  currentRecipe?: Recipe | null
  currentProposal?: Proposal | null
  checkpoint?: Checkpoint | null
}
export type Run = {
  recipeInputs?: Checkpoint['recipeInputs']
  app: FastifyInstance
  signal: AbortSignal
  deadline: number
  artifactsChanged: boolean
  message: string
  catalogDecision?: CatalogDecision
  toolDecision?: ToolDecision
  marketSearch?: (input: MarketInput, signal: AbortSignal) => Promise<unknown>
  market: Map<string, MarketBatch>
  marketVisibleKeys?: Set<string>
  marketPending: Map<string, Promise<MarketBatch>>
  goalMessage?: string
  activeGoal?: Checkpoint['activeGoal']
  recipeBinding?: Checkpoint['recipeBinding']
  emit: (event: ChatEvent) => void
  context: Context
  products: Map<number, Product>
  selected: Map<string, Product[]>
  candidates: Map<string, Product[]>
  ingredientKeys: Map<string, string>
  recipe: Recipe | null
  productScope?: 'recipe' | 'direct'
  proposal: Proposal | null
  cartAddition?: CartAdditionLine[]
  issues: string[]
  models: Partial<Record<'main' | 'shopping' | 'recipe' | 'product', LanguageModel>>
  modelEnvironment?: NodeJS.ProcessEnv
  catalog?: {
    search: (query: string) => Promise<Product[]>
    offers: (ids: number[]) => Promise<Product[]>
  }
  sources?: (input: { query: string; url?: string }) => Promise<unknown>
  readStock?: (products: Product[], branch?: string) => Promise<unknown>
}
