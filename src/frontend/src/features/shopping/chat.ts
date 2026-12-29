import { post } from '../../shared/http'
import { readNdjson } from '../../shared/ndjson'
import {
  GenerativeWidgetSchema,
  type GenerativeWidget,
  type HitlAction,
} from '../../shared/genui/types'
import type { AbbyStockArtifactData } from './AbbyStockArtifact'
import type { MarketBatch } from './MarketResults'
import type { CatalogProduct } from './ProductResults'
import type { RecipeProposal } from './RecipeArtifact'
import type { RecipeDraft } from './RecipeDraftArtifact'

type ShoppingMode = 'chat' | 'form'

type TurnRequest = {
  message: string
  mode: ShoppingMode
  revision: number
  requestId: string
  entry?: 'shopping'
}

export type PendingTurn = { request: TurnRequest; uncertain: boolean }

export type CartAddition = {
  id: string
  items: { id: number; sku: string; name: string; price: number; quantity: number }[]
}

export type ShoppingHistoryEntry = {
  role: string
  text: string
  turnId?: string
  results?: CatalogProduct[]
  actions?: string[]
  artifact?: AbbyStockArtifactData
  recipe?: RecipeProposal
  ingredients?: RecipeDraft
  market?: MarketBatch[]
  cartAddition?: CartAddition
  widgets?: GenerativeWidget[]
}

type ConversationTurn = {
  id?: string
  message: string
  response: {
    answer: string
    widgets?: unknown[]
    shopping?: {
      products?: CatalogProduct[]
      recipe?: RecipeProposal | Pick<RecipeProposal, 'name'>
      ingredients?: RecipeDraft
      artifact?: AbbyStockArtifactData
      market?: MarketBatch[]
      followUps?: string[]
      cartAddition?: CartAddition
    }
  }
}

export function shoppingConversationHref(id: string) {
  return '/mua-sam?conversation=' + encodeURIComponent(id)
}

export function isShoppingNavigation(action: HitlAction) {
  return (
    action.kind === 'navigate' &&
    !action.external &&
    (action.href === '/mua-sam' || action.href.startsWith('/mua-sam?'))
  )
}

export async function loadConversationHistory(
  id: string,
  options?: RequestInit,
): Promise<ShoppingHistoryEntry[]> {
  const response = await fetch('/api/chat?conversationId=' + encodeURIComponent(id), options)
  if (!response.ok) throw new Error('Chưa tải được cuộc trò chuyện.')
  const { turns }: { turns: ConversationTurn[] } = await response.json()
  return turns.flatMap(({ id: turnId, message, response: { answer, shopping, widgets } }) => {
    const shoppingWidgets = widgets?.flatMap((raw) => {
      const parsed = GenerativeWidgetSchema.safeParse(raw)
      if (!parsed.success || parsed.data.domain !== 'shopping') return []
      const widget = parsed.data
      return [
        {
          ...widget,
          hitlActions: widget.hitlActions.filter((action) => !isShoppingNavigation(action)),
        },
      ]
    })
    return [
      { role: 'user', text: message },
      {
        role: 'assistant',
        text: answer,
        turnId,
        results: shopping?.products,
        widgets: shoppingWidgets,
        recipe: shopping?.recipe && 'rows' in shopping.recipe ? shopping.recipe : undefined,
        ingredients: shopping?.ingredients,
        market: shopping?.market,
        artifact: shopping?.artifact,
        actions: shopping?.followUps,
        cartAddition: shopping?.cartAddition,
      },
    ]
  })
}

export function prepareTurn(
  message: string,
  mode: ShoppingMode,
  revision: number,
  previous: PendingTurn | null,
  entry?: 'shopping',
): PendingTurn {
  const text = message.trim()
  if (
    previous?.request.message === text &&
    previous.request.mode === mode &&
    previous.request.entry === entry
  )
    return previous
  return {
    request: { message: text, mode, revision, requestId: crypto.randomUUID(), entry },
    uncertain: false,
  }
}

type TurnUpdates = {
  progress: (message: string) => void
  answer?: (text: string) => void
  delta?: (text: string) => void
  products?: (products: unknown[]) => void
  recipe?: (proposal: unknown) => void
  ingredients?: (progress: unknown) => void
  market?: (results: unknown[]) => void
}

function updateTurn(event: any, updates: TurnUpdates) {
  if (event.type === 'progress' && typeof event.message === 'string')
    updates.progress(event.message)
  if (event.type === 'answer' && typeof event.text === 'string') updates.answer?.(event.text)
  if (event.type === 'text-delta' && typeof event.text === 'string') updates.delta?.(event.text)
  if (event.type === 'products' && Array.isArray(event.products)) updates.products?.(event.products)
  if (event.type === 'recipe' && 'proposal' in event) updates.recipe?.(event.proposal)
  if (event.type === 'ingredients' && 'progress' in event) updates.ingredients?.(event.progress)
  if (event.type === 'market' && Array.isArray(event.results)) updates.market?.(event.results)
}

function readTurn(response: Response, updates: TurnUpdates) {
  return readNdjson(response, (event) => {
    updateTurn(event, updates)
    if (event.type === 'result') return { status: event.status, data: event.payload }
  })
}

export async function submitShoppingConversation(
  turn: PendingTurn,
  conversationId: string,
  updates: TurnUpdates,
  signal: AbortSignal,
) {
  const { message, requestId: id } = turn.request
  const options = post({ id, message, conversationId, mode: 'shopping', entry: 'shopping' })
  const response = await fetch('/api/chat', {
    ...options,
    signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
  })
  if (!response.headers.get('Content-Type')?.includes('application/x-ndjson'))
    return response.status
  return readNdjson<number>(response, (event) => {
    if (event.type === 'shopping-update') updateTurn(event.event, updates)
    if (event.type === 'result') return event.status
  })
}

export function shoppingTurnFailure(status: number) {
  if (status === 429) return 'Chat Mua sắm đang bận. Bạn thử gửi lại sau ít giây nhé.'
  if (status === 503) return 'Chat Mua sắm đang tạm gián đoạn. Bạn có thể thử gửi lại.'
  if (status === 504) return 'Chat Mua sắm mất quá lâu để trả lời. Bạn có thể thử gửi lại.'
  return 'Mình chưa xác nhận được lượt gửi. Bạn có thể thử lại.'
}

export async function submitTurn<View extends { revision: number }>(
  turn: PendingTurn,
  updates?: TurnUpdates,
  signal?: AbortSignal,
  url = '/api/shopping',
) {
  let failure = shoppingTurnFailure(0)
  try {
    const options = post(turn.request)
    if (updates) {
      const headers = new Headers(options.headers)
      headers.set('Accept', 'application/x-ndjson')
      options.headers = headers
    }
    const response = await fetch(url, { ...options, signal })
    const { status, data } =
      updates && response.headers.get('Content-Type')?.includes('application/x-ndjson')
        ? await readTurn(response, updates)
        : { status: response.status, data: await response.json() }
    if (status === 409 && data?.code === 'shopping-chat-changed')
      return { kind: 'chat-changed' as const }
    if (status === 409 && typeof data?.view?.revision === 'number') {
      return {
        kind: 'conflict' as const,
        view: data.view as View,
        retry: turn.uncertain ? turn : null,
      }
    }
    if (status === 200 && typeof data?.revision === 'number')
      return { kind: 'success' as const, view: data as View }
    failure = shoppingTurnFailure(status)
  } catch {
    if (signal?.aborted) return { kind: 'cancelled' as const, retry: { ...turn, uncertain: true } }
    // A dropped response can leave the turn committed. Keep its ID and original revision.
  }
  return { kind: 'uncertain' as const, retry: { ...turn, uncertain: true }, failure }
}

export const turnConflictMessage = (retry: PendingTurn | null) =>
  retry
    ? 'Giỏ đã đổi và mình chưa xác nhận được lượt gửi trước. Bạn xem lịch sử trước khi gửi câu khác nhé.'
    : 'Giỏ đã đổi. Mình giữ câu của bạn để gửi lại khi bạn sẵn sàng.'
