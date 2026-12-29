import { runShoppingInHomeScope } from '../../../shopping/turn-scope.mjs'
import { shoppingWidgets } from './widgets.mjs'

const previewFieldByEvent = {
  ingredients: 'progress',
  recipe: 'proposal',
  products: 'products',
  market: 'results',
}

async function receiveShoppingStream(response, onEvent) {
  let buffer = ''
  for await (const chunk of response.stream().setEncoding('utf8')) {
    const lines = (buffer + chunk).split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line) continue
      const event = JSON.parse(line)
      if (event.type === 'result') return event
      onEvent(event)
    }
  }
  throw new Error('Shopping stream ended before the result')
}

function createShoppingPublisher(onEvent, { shoppingPage, signal, widgetContext, revision }) {
  let preview = { revision }
  const publishWidgets = (widgets) => {
    onEvent?.({
      type: 'widgets',
      widgets: widgets.map((widget) => ({ ...widget, hitlActions: [] })),
    })
  }
  return {
    onEvent(event) {
      if (signal.aborted) return
      if (shoppingPage || ['progress', 'answer', 'text-delta'].includes(event.type)) {
        onEvent?.(event)
      } else if (Object.hasOwn(previewFieldByEvent, event.type)) {
        preview[event.type] = event[previewFieldByEvent[event.type]] ?? undefined
        publishWidgets(shoppingWidgets(preview, widgetContext))
      }
    },
    complete(widgets) {
      if (!shoppingPage) publishWidgets(widgets)
    },
  }
}

export async function answerShopping(
  app,
  headers,
  input,
  scope,
  trace,
  { onEvent, shoppingPage = false } = {},
) {
  const { signal } = scope
  const current = await app.inject({ method: 'GET', url: '/api/shopping', headers, signal })
  if (current.statusCode !== 200) {
    trace.event('shopping.handoff.rejected', { method: 'GET', statusCode: current.statusCode })
    throw Object.assign(new Error('Shopping context unavailable'), {
      statusCode: current.statusCode,
    })
  }
  const widgetContext = {
    id: input.id,
    conversationId: scope.conversationId,
    fetchedAt: new Date().toISOString(),
  }
  const revision = current.json().revision
  const publisher = createShoppingPublisher(onEvent, {
    shoppingPage,
    signal,
    widgetContext,
    revision,
  })
  const delivery = await runShoppingInHomeScope(
    app,
    input.id,
    { ...scope, shoppingPage },
    async () => {
      const result = await app.inject({
        method: 'POST',
        url: '/api/shopping',
        headers: onEvent ? { ...headers, accept: 'application/x-ndjson' } : headers,
        payloadAsStream: Boolean(onEvent),
        payload: {
          message: input.message,
          mode: 'chat',
          entry: 'shopping',
          revision,
          requestId: input.id,
        },
      })
      const isStream = String(result.headers['content-type']).includes('application/x-ndjson')
      return onEvent && isStream
        ? receiveShoppingStream(result, publisher.onEvent)
        : {
            status: result.statusCode,
            payload: result.json(),
            retryAfter: result.headers?.['retry-after']
              ? String(result.headers['retry-after'])
              : undefined,
          }
    },
  )
  signal.throwIfAborted()
  const { status, payload, retryAfter } = delivery
  const actions = [{ kind: 'open-shopping', conversationId: scope.conversationId }]
  if (status !== 200) {
    trace.event('shopping.handoff.rejected', { method: 'POST', statusCode: status })
    throw Object.assign(new Error('Shopping turn must be retried'), {
      statusCode: status,
      ...(retryAfter ? { responseHeaders: { 'retry-after': String(retryAfter) } } : {}),
    })
  }
  const view = payload
  const turn = view.history?.findLast(
    (entry) => entry.role === 'assistant' && entry.requestId === input.id,
  )
  if (!turn)
    return { answer: 'Lượt mua sắm đã được lưu. Bạn có thể mở giỏ để xem lịch sử.', actions }
  const recipe = turn.recipe
  const shopping = {
    revision: turn.shoppingRevision ?? view.revision,
    products: turn.results?.map(
      ({ id, name, sku, url, price, online, image, branchChecks, checkedStock, stock }) => ({
        id,
        name,
        sku,
        url,
        price,
        online,
        image,
        branchChecks,
        checkedStock,
        stock,
      }),
    ),
    branches: view.branches,
    market: turn.market?.length ? turn.market : undefined,
    artifact: turn.artifact,
    followUps: turn.actions,
    cartAddition: turn.cartAddition,
    recipe,
    ingredients: recipe ? undefined : (turn.ingredients ?? undefined),
  }
  const widgets = shoppingWidgets(shopping, widgetContext)
  publisher.complete(widgets)
  return {
    answer: turn.text || 'Bạn có thể mở giỏ Abby để xem kết quả.',
    actions,
    toolRounds: turn.toolRounds,
    shopping,
    ...(widgets.length && { widgets }),
  }
}
