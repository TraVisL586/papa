import { PassThrough } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { defaultConversationId } from '../agent/memory/conversation-repository.js'
import { ABBY_STOCK_ARTIFACT } from '../agent/skills/abby-shopping-artifacts/index.mjs'
import { readWallet } from '../wallet/routes.mjs'
import { getProductOffers } from './abby.mjs'
import { constructPlan, initialState, outlets, shortageReply, turn } from './journey.mjs'
import { branchStatus, createStockSource, readProductStock } from './stock.mjs'
import { evaluateSpend, spendAlert } from './spend-check.mjs'
import { transaction } from '../../platform/transaction.mjs'
import { cartScope, lockCart, registerWatches, resumeVersion } from './watches.mjs'
import { readShoppingHomeScope } from './turn-scope.mjs'
import { applyRecipeProposal } from './recipe-plan.mjs'
import {
  archiveShoppingChat,
  currentShoppingChat,
  listShoppingChats,
  recordShoppingChat,
  shoppingTurns,
} from './chat-history.mjs'
import { consumePaidCart, findPaidCartRevision } from './cart-checkout.mjs'

const emptyConversation = () => ({
  state: initialState(),
  view: { plan: null, revision: 0, history: [] },
})
const hasCartItems = (view) => Boolean(view.plan?.items.length || view.catalogItems?.length)
const branches = outlets.map(([name]) => name)
const branchName = z.enum(branches)
const revisionSchema = z.number().int().nonnegative()
const conversationQuery = z.string().uuid().optional()
const resumeRequest = z.object({
  revision: revisionSchema,
  reviewedVersion: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
})
const recipeApprovalRequest = z.object({
  revision: revisionSchema,
  proposalId: z.string().uuid(),
  acceptEstimated: z.boolean().optional(),
})
const artifactStockQuery = z.object({ sku: z.string().trim().min(1).max(40), branch: branchName })
const artifactWatchRequest = artifactStockQuery.extend({
  revision: revisionSchema,
  quantity: z.number().int().min(1).max(30),
  expectedWatchId: z.string().uuid().nullable().optional(),
})
const recentRequestLimit = 80
const testItems = [
  { id: 561181, name: 'Set brownie mini', sku: 'B12191' },
  { id: 477036, name: 'Trứng gà', sku: 'B5217' },
]
const testItemIds = new Set(testItems.map((item) => item.id))
const testStockCellCount = branches.length * testItems.length

function appendHistory(view, ...entries) {
  return [...(view.history ?? []), ...entries].slice(-80)
}

function conversationOf(turn) {
  return (
    turn.homeConversationId ?? (turn.historySource === 'home' ? defaultConversationId : undefined)
  )
}

function conversationTurns(view, conversationId) {
  return (view.history ?? []).filter((turn) => conversationOf(turn) === conversationId)
}

function restoreLegacyHomeContext(session) {
  // Older Home turns used the direct Shopping slot when the conversation had the default ID.
  const latest = session.view.history?.findLast(
    (turn) => turn.role === 'assistant' && turn.requestId,
  )
  const defaultWasHome = latest?.historySource === 'home' && !latest.homeConversationId
  const conversationId =
    session.recipeProposalConversation ?? (defaultWasHome ? defaultConversationId : undefined)
  if (!conversationId) return session
  const contexts = (session.agentConversations ??= {})
  const context = contexts[conversationId] ?? {}
  const proposal = session.recipeProposal
  const approved = proposal && session.lastRecipeApproval === proposal.id
  contexts[conversationId] = {
    ...(defaultWasHome && { recipe: session.agentRecipe, checkpoint: session.agentCheckpoint }),
    ...context,
    ...(proposal && { proposal: approved ? null : proposal }),
    ...(approved && { lastApproval: proposal.id }),
  }
  if (defaultWasHome) {
    session.agentRecipe = null
    session.agentCheckpoint = null
  }
  session.recipeProposal = null
  session.recipeProposalConversation = null
  session.lastRecipeApproval = null
  session.view.activeRecipeProposalId = null
  return session
}

function scopedView(session, conversationId) {
  const { view } = session
  return {
    ...view,
    history: conversationTurns(view, conversationId),
    activeRecipeProposalId: session.agentConversations?.[conversationId]?.proposal?.id ?? null,
  }
}

function restorePendingCartAdditions(session) {
  if (session.pendingCartAdditions) return session
  const pending = {}
  for (const turn of session.view.history ?? []) {
    if (turn.role !== 'assistant' || !turn.requestId) continue
    const owner = conversationOf(turn) ?? 'direct'
    const proposal = turn.cartAddition
    if (proposal && !session.appliedCartAdditions?.[proposal.id]) pending[owner] = proposal
    else delete pending[owner]
  }
  session.pendingCartAdditions = pending
  return session
}

function listedProductId(view, sku) {
  for (const turn of [...(view.history ?? [])].reverse()) {
    if (turn.role !== 'assistant') continue
    const product = turn.results?.find((item) => item.sku === sku)
    if (product) return product.id
    if (turn.artifact?.kind === ABBY_STOCK_ARTIFACT && turn.artifact.sku === sku)
      return turn.artifact.productId
  }
}

function sameItems(first, second, includePrice = false) {
  const lines = (items) =>
    items.map(({ id, sku, price, quantity }) =>
      includePrice ? [id, sku, quantity, price] : [id, sku, quantity],
    )
  return JSON.stringify(lines(first)) === JSON.stringify(lines(second))
}

function updateEditedPlan(plan, items, state, branch) {
  const total = items.every((item) => Number.isSafeInteger(item.price))
    ? items.reduce((sum, item) => sum + item.price * item.quantity, 0)
    : null
  return {
    ...plan,
    items,
    branch,
    total,
    manuallyEdited: true,
    alternatives: [],
    complete: Boolean(plan.allSkus ?? plan.complete) && total !== null,
    online: items.every((item) => item.online === true),
    budgetResult:
      state.budget == null || total === null ? null : total <= state.budget ? 'within' : 'over',
  }
}

async function addCatalogItems(existing, lines, readOffers = getProductOffers) {
  const items = new Map(existing.map((item) => [item.id, item]))
  for (const line of lines) {
    if ((items.get(line.id)?.quantity ?? 0) + line.quantity > 30) {
      return { error: 'Số lượng tối đa là 30 đơn vị cho mỗi sản phẩm.' }
    }
  }
  let offers
  try {
    offers = await readOffers(
      lines.map((line) => line.id),
      { fresh: true },
    )
  } catch {
    return { error: 'Chưa đọc được thông tin Abby. Bạn có thể thử lại.' }
  }
  const byId = new Map(offers.map((offer) => [offer.id, offer]))
  for (const line of lines) {
    const offer = byId.get(line.id)
    if (
      !offer ||
      offer.error ||
      offer.sku !== line.sku ||
      offer.online !== true ||
      !Number.isFinite(offer.price) ||
      offer.price < 0 ||
      (line.price !== undefined && offer.price !== line.price)
    ) {
      return {
        error:
          'Giá hoặc tình trạng bán online đã đổi hoặc chưa được xác minh. Hãy yêu cầu phương án mới.',
      }
    }
    items.set(line.id, { ...offer, quantity: (items.get(line.id)?.quantity ?? 0) + line.quantity })
  }
  return { items: [...items.values()] }
}

export function registerShopping(
  app,
  guest,
  _agent,
  services,
  { readRecipeOffers, readCatalogOffers, chat, adaptive, isDemoRecipient, onCartChanged } = {},
  demoMode = false,
) {
  const sessions = new Map()
  const active = new Set()
  const pool = services?.pool
  const stock = createStockSource(testItems, { demoMode, pool, isDemoRecipient })

  const watches = registerWatches(app, guest, services, stock)

  async function refreshEditedPlan(id, plan, state, source) {
    const offers = await (readCatalogOffers ?? getProductOffers)(
      plan.items.map((item) => item.id),
      { fresh: true },
    )
    const byId = new Map(offers.map((offer) => [offer.id, offer]))
    if (plan.items.some((item) => byId.get(item.id)?.sku !== item.sku)) return null
    const items = plan.items.map((item) => ({
      ...item,
      ...byId.get(item.id),
      quantity: item.quantity,
    }))
    const branch = state.branch
      ? branchStatus(items, await stock.read(id, items, { fresh: true, source }), state.branch)
      : null
    return {
      ...updateEditedPlan(plan, items, state, branch),
      fetchedAt: offers[0]?.readAt ?? plan.fetchedAt,
    }
  }

  async function readConversation(db, id) {
    const {
      rows: [row],
    } = await db.query('SELECT conversation FROM shopping_conversations WHERE recipient = $1', [id])
    return row?.conversation ?? emptyConversation()
  }

  async function load(id, db = pool) {
    let conversation = db
      ? await readConversation(db, id)
      : structuredClone(sessions.get(id) ?? emptyConversation())
    if (pool && db === pool && !conversation.cartCheckout && hasCartItems(conversation.view)) {
      const payment = await findPaidCartRevision(pool, id, conversation.view.revision)
      if (payment) {
        conversation = await transaction(pool, async (client) => {
          await lockCart(client, id)
          await consumePaidCart(client, payment)
          return readConversation(client, id)
        })
      }
    }
    return restorePendingCartAdditions(restoreLegacyHomeContext(conversation))
  }

  async function store(id, conversation, expectedRevision, { confirmedBranch, resetCart }, signal) {
    if (!pool) {
      sessions.set(id, conversation)
      return true
    }
    return transaction(pool, async (client) => {
      await lockCart(client, id)
      const latest = await readConversation(client, id)
      if (latest.view.revision !== expectedRevision) return false
      if (!resetCart && latest.cartCheckout) conversation.cartCheckout = latest.cartCheckout
      else delete conversation.cartCheckout
      signal?.throwIfAborted()
      await client.query(
        `INSERT INTO shopping_conversations (recipient, conversation) VALUES ($1, $2)
        ON CONFLICT (recipient) DO UPDATE SET conversation = EXCLUDED.conversation`,
        [id, JSON.stringify(conversation)],
      )
      if (confirmedBranch && adaptive?.recordBranch)
        await adaptive.recordBranch(client, id, conversation.view.revision, confirmedBranch)
      await watches.invalidate(client, id, cartScope(conversation.view))
      if (typeof onCartChanged === 'function') {
        await onCartChanged(client, id, conversation.view)
      }
      return true
    })
  }

  async function show(id, view, includeStockTable = false) {
    const hasItems = hasCartItems(view)
    const source = await stock.sourceFor(id)
    const [watch, wallet] = await Promise.all([
      watches.current?.(id, source),
      hasItems
        ? readWallet(pool, id).catch((error) => {
            app.log.warn({ code: error.code }, 'Unable to read wallet for shopping warning')
            return null
          })
        : null,
    ])
    const canWatchThis = watches.enabledFor(source)
    return {
      ...view,
      plan: view.plan && {
        ...view.plan,
        alternatives: (view.plan.alternatives ?? []).filter((option) => option.id),
      },
      branches,
      watchAvailable:
        canWatchThis &&
        Boolean(
          cartScope(view) && view.plan?.items.some((item) => stock.canWatchProduct(item, source)),
        ),
      stockWatchAvailable: canWatchThis,
      watch: watch ?? null,
      spendAlert: hasItems ? spendAlert(evaluateSpend(view, wallet)) : null,
      stockSource: source,
      ...(stock.localTesting
        ? {
            testItems,
            testStockScenario: stock.scenario(id),
          }
        : {}),
      ...(includeStockTable && source === 'test'
        ? {
            testItems,
            testStockRows: await stock.readFixtures(id),
          }
        : {}),
    }
  }

  async function readCartSpend(id, view) {
    if (!hasCartItems(view)) return null
    return evaluateSpend(view, await readWallet(pool, id), { includeRecurring: true })
  }

  async function showConversation(id, session, conversationId, chatId, includeStockTable = false) {
    const view = conversationId
      ? scopedView(session, conversationId)
      : chatId
        ? { ...session.view, history: shoppingTurns(session.view) }
        : session.view
    const activeCartAdditionId =
      session.pendingCartAdditions[conversationId ?? 'direct']?.id ?? null
    return show(id, { ...view, activeCartAdditionId }, includeStockTable)
  }

  async function mutate(request, reply, action, stream = null) {
    const id = guest(request, reply)
    const chatId = request.query?.chat
    const homeScope = reply.raw.isLightMyRequest
      ? readShoppingHomeScope(app, id, request.body?.requestId)
      : undefined
    const selected = conversationQuery.safeParse(request.query?.conversation)
    if (!selected.success || (chatId && selected.data))
      return reply.code(400).send({ error: 'Hội thoại Mua sắm không hợp lệ.' })
    const conversationId = homeScope?.conversationId ?? selected.data
    const cancellation = new AbortController()
    const disconnect = () => {
      if (!reply.raw.writableEnded) cancellation.abort()
    }
    const directTimeout = homeScope ? null : AbortSignal.timeout(90_000)
    const signal = homeScope
      ? AbortSignal.any([cancellation.signal, homeScope.signal])
      : AbortSignal.any([cancellation.signal, directTimeout])
    const wantsStream = String(request.headers.accept ?? '').includes('application/x-ndjson')
    const writeNdjson = (event) => {
      if (!stream || stream.destroyed || stream.writableEnded || cancellation.signal.aborted) return
      const ok = stream.write(JSON.stringify(event) + '\n')
      if (!ok) {
        stream.once('drain', () => {})
      }
    }
    const emit = (event) => writeNdjson(event)
    const respond = (status, payload, retryAfter) => {
      if (!stream || !stream.writable) {
        if (retryAfter) reply.header('Retry-After', retryAfter)
        return status === 200 ? payload : reply.code(status).send(payload)
      }
      if (!stream.destroyed && !stream.writableEnded) {
        emit({ type: 'result', status, payload, ...(retryAfter ? { retryAfter } : {}) })
        stream.end()
      }
      return reply
    }
    const chatChanged = (session) => chatId && currentShoppingChat(session)?.id !== chatId
    const conflict = async (message) => {
      const session = await load(id)
      if (chatChanged(session)) return respond(409, { code: 'shopping-chat-changed' })
      return respond(409, {
        error: message ?? 'Giỏ đã thay đổi. Hãy xem lại trước khi thực hiện.',
        view: await showConversation(id, session, conversationId, chatId),
      })
    }
    // Check concurrency BEFORE opening NDJSON stream headers so busy requests return a true HTTP 429 JSON.
    const alreadyActive = active.has(id)
    if (alreadyActive) {
      if ((request.raw.isLightMyRequest || !wantsStream) && request.body?.entry === 'shopping') {
        return reply.code(429).send({ code: 'shopping-busy' })
      }
      const session = await load(id)
      if (chatChanged(session)) return reply.code(409).send({ code: 'shopping-chat-changed' })
      return reply.code(429).send({
        code: 'shopping-busy',
        error: 'PAPA đang xử lý một yêu cầu khác.',
        view: await showConversation(id, session, conversationId, chatId),
      })
    }
    active.add(id)
    reply.raw.once('close', disconnect)
    request.raw.socket?.once('close', disconnect)
    if (stream) {
      stream.on('error', () => cancellation.abort())
      reply
        .header('X-Accel-Buffering', 'no')
        .type('application/x-ndjson; charset=utf-8')
        .send(stream)
      emit({ type: 'progress', message: 'Mình đang xử lý yêu cầu mua sắm…' })
    }
    try {
      homeScope?.signal.throwIfAborted()
      const session = await load(id)
      if (chatChanged(session)) return respond(409, { code: 'shopping-chat-changed' })
      const previous = session.view
      const result = await action({
        id,
        session,
        previous,
        conflict,
        emit,
        signal,
        homeScope,
        conversationId,
        progress: (message) => emit({ type: 'progress', message }),
      })
      homeScope?.signal.throwIfAborted()
      if (!result || result === reply) return result
      if (result.updated) {
        if (!(await store(id, session, previous.revision, result, homeScope?.signal)))
          return await conflict()
        if (session.view.reply && !result.streamed)
          emit({ type: 'answer', text: session.view.reply })
      }
      const view = await showConversation(id, session, conversationId, chatId)
      return result.error ? respond(409, { error: result.error, view }) : respond(200, view)
    } catch (error) {
      if (homeScope?.signal.aborted || directTimeout?.aborted)
        return respond(504, { code: 'shopping-interrupted' })
      const status = error?.lastError?.statusCode ?? error?.statusCode
      if (status === 429 || status === 503) {
        const headers = error?.lastError?.responseHeaders ?? error?.responseHeaders
        const retryAfter = headers?.['retry-after'] ?? headers?.['Retry-After']
        return respond(
          status,
          {
            code: status === 429 ? 'model-busy' : 'model-unavailable',
            error:
              status === 429
                ? 'Dịch vụ AI đang giới hạn lượt gọi. Bạn thử lại sau vài giây nhé.'
                : 'Dịch vụ AI đang quá tải.',
          },
          retryAfter ? String(retryAfter) : undefined,
        )
      }
      if (!stream) throw error
      app.log.error({ errorName: error.name }, 'Shopping turn stream failed')
      return respond(500, { error: 'Mình chưa xác nhận được lượt gửi.' })
    } finally {
      reply.raw.removeListener('close', disconnect)
      request.raw.socket?.removeListener('close', disconnect)
      active.delete(id)
    }
  }

  app.get('/api/shopping', async (request, reply) => {
    const id = guest(request, reply)
    const selected = conversationQuery.safeParse(request.query?.conversation)
    if (!selected.success || (request.query?.chat && selected.data)) return reply.code(400).send()
    const session = await load(id)
    if (request.query?.chat) {
      if (currentShoppingChat(session)?.id !== request.query.chat) return reply.code(409).send()
    }
    return showConversation(
      id,
      session,
      selected.data,
      request.query?.chat,
      request.query?.stockTable === '1',
    )
  })

  app.get('/api/shopping/conversations/:id', async (request, reply) => {
    const id = guest(request, reply)
    const session = await load(id)
    if (currentShoppingChat(session)?.id === request.params.id) return { active: true }
    const archived = session.archivedChats?.find((chat) => chat.id === request.params.id)
    return archived
      ? { active: false, title: archived.title, turns: archived.turns }
      : reply.code(404).send()
  })

  app.get('/api/shopping/artifacts/stock', async (request, reply) => {
    const id = guest(request, reply)
    const lookup = artifactStockQuery.safeParse(request.query)
    if (!lookup.success)
      return reply.code(400).send({ error: 'Chọn chi nhánh Abby hợp lệ để kiểm tồn.' })
    const { sku, branch } = lookup.data
    const { view } = await load(id)
    const productId = listedProductId(view, sku)
    if (!productId)
      return reply.code(404).send({ error: 'Thẻ kiểm tồn này không có trong phiên của bạn.' })

    try {
      const [offer] = await getProductOffers([productId])
      if (!offer || offer.error || offer.sku !== sku) {
        return reply
          .code(409)
          .send({ error: 'Abby chưa xác nhận lại SKU này. Hãy tra lại sản phẩm.' })
      }
      const source = await stock.sourceFor(id)
      const inventories = await stock.read(id, [offer], { fresh: true, source })
      const [
        { outcome, quantity, label, updatedAt, sourceError, source: rowSource, watchAvailable },
      ] = branchStatus([{ ...offer, quantity: 1 }], inventories, branch).details
      if (sourceError)
        return reply.code(503).send({ error: 'Chưa đọc được tồn Abby. Bạn có thể thử lại.' })
      const effectiveSource = rowSource ?? source
      return {
        sku,
        branch,
        outcome,
        quantity,
        label,
        updatedAt: effectiveSource === 'test' && outcome === 'unknown' ? null : updatedAt,
        source: effectiveSource,
        ...(watchAvailable !== undefined ? { watchAvailable } : {}),
      }
    } catch {
      return reply.code(503).send({ error: 'Chưa đọc được tồn Abby. Bạn có thể thử lại.' })
    }
  })

  app.post('/api/shopping/artifacts/watch', async (request, reply) => {
    const id = guest(request, reply)
    const source = await stock.sourceFor(id)
    if (!watches.enabledFor(source))
      return reply.code(503).send({ error: 'Theo dõi tồn Abby chưa được bật.' })
    const input = artifactWatchRequest.safeParse(request.body)
    if (!input.success)
      return reply.code(400).send({ error: 'Chọn SKU, chi nhánh và số gói hợp lệ.' })
    const { sku, branch, revision, quantity, expectedWatchId } = input.data
    const { view } = await load(id)
    const productId = listedProductId(view, sku)
    if (!productId)
      return reply.code(404).send({ error: 'Thẻ kiểm tồn này không có trong phiên của bạn.' })
    if (revision !== view.revision)
      return reply.code(409).send({
        error: 'Giỏ đã đổi. Bạn hãy tải lại trước khi theo dõi.',
        view: await show(id, view),
      })
    let offer
    try {
      ;[offer] = await getProductOffers([productId])
    } catch {
      return reply.code(503).send({ error: 'Chưa đọc được Abby. Bạn có thể thử lại.' })
    }
    if (offer?.sku !== sku)
      return reply
        .code(409)
        .send({ error: 'Abby chưa xác nhận lại SKU này. Hãy tra lại sản phẩm.' })
    const catalog = {
      catalog: true,
      state: { ...initialState(), count: quantity, branch },
      plan: {
        items: [{ ...offer, quantity }],
        dish: offer.name,
        unit: 'gói',
        total: offer.price === null ? null : offer.price * quantity,
        fetchedAt: offer.readAt,
      },
    }
    return watches.start(id, { view, catalog, expectedWatchId }, reply)
  })

  app.post('/api/shopping/refresh-prices', (request, reply) =>
    mutate(request, reply, async ({ session, previous, conflict }) => {
      const revision = revisionSchema.safeParse(request.body?.revision)
      if (!revision.success) return reply.code(400).send({ error: 'Phiên bản giỏ không hợp lệ.' })
      if (revision.data !== previous.revision) return conflict()
      const items = [...(previous.plan?.items ?? []), ...(previous.catalogItems ?? [])]
      if (!items.length) return reply.code(400).send({ error: 'Giỏ đang trống.' })
      let offers
      try {
        offers = await getProductOffers([...new Set(items.map((item) => item.id))], { fresh: true })
      } catch {
        return reply.code(503).send({ error: 'Chưa đọc được giá từ Abby. Bạn thử lại sau.' })
      }
      const byId = new Map(offers.map((offer) => [offer.id, offer]))
      if (items.some((item) => !Number.isSafeInteger(byId.get(item.id)?.price))) {
        return reply.code(409).send({ error: 'Abby chưa có giá cho tất cả sản phẩm trong giỏ.' })
      }
      const reprice = (entries) =>
        entries.map((item) => ({ ...item, price: byId.get(item.id).price }))
      const plan = previous.plan
      const planItems = plan ? reprice(plan.items) : []
      session.view = {
        ...previous,
        revision: previous.revision + 1,
        sourceUnavailable: false,
        ...(plan && {
          plan: {
            ...plan,
            items: planItems,
            alternatives: [],
            total: planItems.reduce((sum, item) => sum + item.price * item.quantity, 0),
            fetchedAt: offers[0].readAt,
          },
        }),
        ...(previous.catalogItems && { catalogItems: reprice(previous.catalogItems) }),
      }
      return { updated: true }
    }),
  )

  app.post('/api/shopping/spend-check', async (request, reply) => {
    const id = guest(request, reply)
    const revision = revisionSchema.safeParse(request.body?.revision)
    if (!revision.success) return reply.code(400).send({ error: 'Phiên bản giỏ không hợp lệ.' })
    const { view } = await load(id)
    if (revision.data !== view.revision) {
      return reply
        .code(409)
        .send({ error: 'Giỏ đã đổi. Bạn kiểm lại giỏ mới nhé.', view: await show(id, view) })
    }
    const spend = await readCartSpend(id, view)
    if (!spend) {
      return reply.code(400).send({ error: 'Bạn cần có sản phẩm trong giỏ trước khi kiểm chi.' })
    }
    return spend
  })

  app.post('/api/shopping/cart/item', (request, reply) =>
    mutate(request, reply, ({ session, previous, conflict }) => {
      const input = z
        .object({
          revision: revisionSchema,
          section: z.enum(['recipe', 'catalog']),
          id: z.number().int().positive().safe(),
          quantity: z.number().int().min(0).max(30),
        })
        .strict()
        .safeParse(request.body)
      if (!input.success)
        return reply.code(400).send({ error: 'Món, số lượng hoặc phiên bản giỏ không hợp lệ.' })
      const { revision, section, id, quantity } = input.data
      if (revision !== previous.revision) return conflict()
      const items = section === 'recipe' ? previous.plan?.items : previous.catalogItems
      const current = items?.find((item) => item.id === id)
      if (!current) return conflict('Món này không còn trong giỏ.')
      if (current.quantity === quantity) return { updated: false }
      const changed = items.flatMap((item) =>
        item.id !== id ? [item] : quantity === 0 ? [] : [{ ...item, quantity }],
      )
      const next = { ...previous, revision: revision + 1 }
      if (section === 'catalog') next.catalogItems = changed
      else
        next.plan = changed.length
          ? updateEditedPlan(previous.plan, changed, session.state, null)
          : null
      if (!hasCartItems(next)) next.sourceUnavailable = false
      session.view = next
      return { updated: true }
    }),
  )

  app.post('/api/shopping/watches/:id/resume', (request, reply) =>
    mutate(request, reply, async ({ id, session, previous, conflict }) => {
      const watchId = z.string().uuid().safeParse(request.params.id)
      if (!watchId.success) return reply.code(404).send()
      const snapshot = await watches.loadSnapshot?.(id, watchId.data)
      if (!snapshot)
        return reply.code(404).send({ error: 'Không tìm thấy hồ sơ theo dõi trong phiên này.' })
      const input = resumeRequest.safeParse(request.body)
      if (!input.success) return reply.code(400).send({ error: 'Phiên bản giỏ không hợp lệ.' })
      const { revision, reviewedVersion } = input.data
      if (
        reviewedVersion &&
        session.lastResume?.watchId === watchId.data &&
        session.lastResume.revision === revision &&
        session.lastResume.reviewedVersion === reviewedVersion &&
        previous.revision === revision + 1
      )
        return { updated: false }
      if (previous.revision !== revision) return conflict()

      const source = await stock.sourceFor(id)
      const state = snapshot.catalog
        ? session.state
        : { ...snapshot.state, budget: session.state.budget }
      let plan
      try {
        if (snapshot.catalog) {
          const [saved] = snapshot.plan.items
          const [offer] = await getProductOffers([saved.id], { fresh: true })
          if (offer?.sku !== saved.sku)
            return conflict('Abby chưa xác nhận đúng SKU đã lưu. Hãy thử kiểm tra lại.')
          const items = [{ ...offer, quantity: saved.quantity }]
          const branch = branchStatus(
            items,
            await stock.read(id, items, { fresh: true, source }),
            snapshot.state.branch,
          )
          plan = {
            items,
            branch,
            allSkus: true,
            total: offer.price === null ? null : offer.price * saved.quantity,
          }
        } else if (snapshot.plan.manuallyEdited) {
          plan = await refreshEditedPlan(id, snapshot.plan, state, source)
        } else {
          plan = await constructPlan(
            state,
            (items, options) => stock.read(id, items, { ...options, source }),
            {
              recipeIndex: snapshot.plan.recipeIndex,
              fresh: true,
            },
          )
        }
      } catch {
        return reply.code(503).send({ error: 'Chưa đọc được Abby để mở lại giỏ theo dõi.' })
      }
      if (!plan?.allSkus || !sameItems(snapshot.plan.items, plan.items)) {
        return conflict('Abby chưa xác nhận đúng các SKU đã lưu. Hãy thử kiểm tra lại.')
      }
      const version = resumeVersion(watchId.data, source, plan.items, plan.branch)
      if (version !== reviewedVersion) {
        return reply.code(409).send({
          error: 'Giá hoặc tồn Abby đã đổi. Bạn xem dữ kiện mới rồi xác nhận lại nhé.',
          resumePreview: {
            version,
            source,
            items: plan.items,
            branch: plan.branch,
            total: plan.total,
          },
        })
      }
      if (snapshot.catalog) {
        const [item] = plan.items
        const existing = previous.catalogItems ?? []
        const prior = existing.find((row) => row.id === item.id)
        if (prior && prior.quantity > item.quantity) return { updated: false }
        const selected = { ...item, pickupBranch: snapshot.state.branch }
        const catalogItems = prior
          ? existing.map((row) => (row.id === item.id ? selected : row))
          : [...existing, selected]
        const text = `Đã chuẩn bị ${item.sku} trong giỏ sau khi kiểm lại Abby ${snapshot.state.branch}.`
        session.lastResume = { watchId: watchId.data, revision, reviewedVersion: version }
        session.view = {
          ...previous,
          catalogItems,
          revision: revision + 1,
          history: appendHistory(previous, { role: 'assistant', text }),
        }
        return { updated: true }
      }
      const text =
        'Đã mở lại giỏ theo dõi tại Abby ' +
        state.branch +
        '. ' +
        (shortageReply(plan) ?? 'Bạn có thể xem lại giá và tồn hiện tại trong giỏ.')
      session.state = state
      session.pendingState = null
      session.branchLookup = null
      session.lastResume = { watchId: watchId.data, revision, reviewedVersion: version }
      session.view = {
        ...previous,
        state,
        plan,
        sourceUnavailable: false,
        mode: 'form',
        revision: previous.revision + 1,
        history: appendHistory(previous, { role: 'assistant', text }),
      }
      return { updated: true }
    }),
  )

  app.post('/api/shopping/reset', (request, reply) =>
    mutate(request, reply, ({ session, previous, conversationId }) => {
      if (conversationId)
        return reply.code(400).send({ error: 'Mở hội thoại mới để tiếp tục với giỏ hiện tại.' })
      archiveShoppingChat(session)
      delete session.pendingCartAdditions.direct
      if (!session.appliedRequests && session.requestId)
        session.appliedRequests = [session.requestId]
      Object.assign(session, emptyConversation(), {
        requestId: null,
        pendingState: null,
        lastApproval: null,
        lastResume: null,
        branchLookup: null,
        recipeProposal: null,
        lastRecipeApproval: null,
        agentRecipe: null,
        agentCheckpoint: null,
        recipeProposalConversation: null,
      })
      session.view.history = (previous.history ?? []).filter(
        (turn) => conversationOf(turn) !== undefined,
      )
      session.view.revision = previous.revision + 1
      return { updated: true, resetCart: true }
    }),
  )

  async function runTurn(
    { id, session, previous, conflict, emit, signal, homeScope },
    { message, revision, requestId, mode, homeConversationId },
  ) {
    const appliedRequests =
      session.appliedRequests ?? (session.requestId ? [session.requestId] : [])
    if (appliedRequests.includes(requestId)) {
      if (homeScope) {
        const responseIndex = previous.history?.findLastIndex(
          (row) => row.role === 'assistant' && row.requestId === requestId,
        )
        const original = responseIndex > 0 ? previous.history[responseIndex - 1] : undefined
        if (original?.role !== 'user' || original.text !== message.trim()) return conflict()
      }
      return { updated: false }
    }
    if (revision !== previous.revision) return conflict()
    const historySource = homeScope ? 'home' : mode === 'chat' ? 'shopping' : 'form'
    const source = await stock.sourceFor(id)
    const readStock = (items, options) => stock.read(id, items, { ...options, source })
    const readAvailability = (products, branch) =>
      readProductStock(products, {
        branch,
        readStock,
        source,
        defaultBranches: branches,
      })
    if (mode === 'chat') {
      const [learned, savedPreferences] = await Promise.all([
        adaptive?.shoppingContext(id),
        adaptive?.shoppingPreferences?.(id),
      ])
      const profile = homeScope?.personalProfile
      const preferences = {
        allergies: profile?.shoppingAllergies ?? savedPreferences?.allergies,
        tastes: profile?.shoppingTastes ?? savedPreferences?.tastes,
        equipment: profile?.shoppingEquipment ?? savedPreferences?.equipment,
      }
      const savedConversation = homeConversationId
        ? (session.agentConversations?.[homeConversationId] ?? {})
        : {
            recipe: session.agentRecipe,
            checkpoint: session.agentCheckpoint,
            proposal: session.recipeProposal,
          }
      const resetId = homeScope?.homeResetId
      const reset = homeScope?.resetContext || (resetId && savedConversation.resetId !== resetId)
      const conversation = reset ? {} : savedConversation
      const recentMessages = reset
        ? []
        : (conversation.recentMessages ??
          conversationTurns(previous, homeConversationId).slice(-12))
      const result = await chat.run(
        message.trim(),
        {
          recentMessages,
          state: session.state,
          cart: [...(previous.plan?.items ?? []), ...(previous.catalogItems ?? [])],
          readCartSpend: () => readCartSpend(id, previous),
          deadline: homeScope?.deadline,
          previewOnly: Boolean(homeScope && !homeScope.shoppingPage),
          pool,
          ownerId: id,
          preferences,
          adaptive: {
            ...learned,
            preferredBranch: session.state.branch
              ? undefined
              : (profile?.preferredAbbyBranch ?? learned?.preferredBranch),
          },
          currentRecipe: conversation.recipe ?? null,
          currentProposal: conversation.proposal ?? null,
          checkpoint: conversation.checkpoint ?? null,
        },
        emit,
        readAvailability,
        signal,
      )
      if (signal.aborted) {
        result.reply = 'Đã dừng xử lý. Mình giữ phần đã tìm được để bạn xem và tiếp tục khi cần.'
        result.retry = true
      }
      let preview
      if (
        result.proposal &&
        result.artifactsChanged !== false &&
        result.proposal.id !== conversation.proposal?.id
      ) {
        const { recipe, ...artifact } = result.proposal
        preview = artifact
      }
      const cartAddition =
        !result.retry && result.cartAddition?.length
          ? { id: randomUUID(), items: result.cartAddition }
          : undefined
      const owner = homeConversationId ?? 'direct'
      if (cartAddition) session.pendingCartAdditions[owner] = cartAddition
      else delete session.pendingCartAdditions[owner]
      const entries = [
        { role: 'user', homeConversationId, historySource, text: message.trim() },
        {
          role: 'assistant',
          homeConversationId,
          historySource,
          requestId,
          shoppingRevision: revision + 1,
          text: result.reply,
          results: result.products,
          recipe: preview,
          ingredients: result.ingredients,
          market: result.market,
          toolRounds: result.toolRounds,
          cartAddition,
          actions: result.retry ? [message.trim()] : undefined,
        },
      ]
      if (homeConversationId) {
        const contexts = Object.entries(session.agentConversations ?? {}).filter(
          ([key]) => key !== homeConversationId,
        )
        session.agentConversations = Object.fromEntries([
          ...contexts.slice(-29),
          [
            homeConversationId,
            {
              recipe: result.recipe,
              checkpoint: result.checkpoint,
              proposal: result.proposal?.id === conversation.lastApproval ? null : result.proposal,
              lastApproval: conversation.lastApproval,
              resetId: resetId ?? conversation.resetId,
              recentMessages: [...recentMessages, ...entries].slice(-12),
            },
          ],
        ])
      } else {
        session.agentRecipe = result.recipe
        session.agentCheckpoint = result.checkpoint
        session.recipeProposal = result.proposal
      }
      session.view = {
        ...previous,
        mode: 'model',
        results: undefined,
        reply: result.reply,
        revision: revision + 1,
        activeRecipeProposalId: session.recipeProposal?.id ?? null,
        history: appendHistory(previous, ...entries),
      }
      session.appliedRequests = [...appliedRequests, requestId].slice(-recentRequestLimit)
      return { updated: true, streamed: true }
    }
    const view = await turn(session, message.trim(), undefined, readStock, readAvailability)
    const { artifact, ...nextView } = view
    session.view = {
      ...nextView,
      catalogItems: previous.catalogItems,
      activeRecipeProposalId: previous.activeRecipeProposalId,
      reply: view.reply,
      revision: revision + 1,
      history: appendHistory(
        previous,
        { role: 'user', homeConversationId, historySource, text: message.trim() },
        {
          role: 'assistant',
          homeConversationId,
          historySource,
          requestId,
          text: view.reply,
          results: view.results,
          artifact,
        },
      ),
    }
    session.appliedRequests = [...appliedRequests, requestId].slice(-recentRequestLimit)
    return { updated: true }
  }

  const chatHandler = (request, reply) => {
    const { message, revision, requestId, mode = 'chat' } = request.body ?? {}
    if (
      typeof message !== 'string' ||
      !message.trim() ||
      message.length > 600 ||
      typeof requestId !== 'string' ||
      !requestId.length ||
      requestId.length > 80 ||
      !revisionSchema.safeParse(revision).success ||
      (mode !== 'chat' && mode !== 'form')
    ) {
      return reply.code(400).send({ error: 'Tin nhắn hoặc phiên bản giỏ không hợp lệ.' })
    }
    if (mode === 'chat' && !chat)
      return reply.code(503).send({ error: 'Chat Mua sắm chưa có model để xử lý.' })
    const stream = request.headers.accept === 'application/x-ndjson' ? new PassThrough() : null
    return mutate(
      request,
      reply,
      async (state) => {
        if (state.conversationId && !state.homeScope && mode !== 'form') {
          return reply.code(400).send({ error: 'Gửi lượt tiếp theo qua hội thoại PAPA.' })
        }
        const homeConversationId = state.conversationId
        const direct = !homeConversationId && mode === 'chat'
        const current = direct ? currentShoppingChat(state.session) : undefined
        const result = await runTurn(state, {
          message,
          revision,
          requestId,
          mode,
          homeConversationId,
        })
        if (direct && result?.updated) recordShoppingChat(state.session, current, message.trim())
        return result
      },
      stream,
    )
  }
  app.post('/api/shopping', chatHandler)

  app.post('/api/shopping/catalog/add', (request, reply) =>
    mutate(request, reply, async ({ session, previous, conflict, conversationId }) => {
      const parsed = z
        .object({ sku: z.string().regex(/^B\d{3,9}$/), revision: revisionSchema })
        .safeParse(request.body)
      if (!parsed.success)
        return reply.code(400).send({ error: 'Sản phẩm hoặc phiên bản giỏ không hợp lệ.' })
      if (parsed.data.revision !== previous.revision) return conflict()
      const { sku } = parsed.data
      const id = listedProductId(
        conversationId ? scopedView(session, conversationId) : previous,
        sku,
      )
      if (!id) return conflict('Sản phẩm này chưa được xác minh trong chat.')
      const result = await addCatalogItems(
        previous.catalogItems ?? [],
        [{ id, sku, quantity: 1 }],
        readCatalogOffers,
      )
      if (result.error) return conflict(result.error)
      const text = 'Đã thêm ' + sku + ' vào giỏ PAPA.'
      session.view = {
        ...previous,
        catalogItems: result.items,
        revision: previous.revision + 1,
        reply: text,
        history: appendHistory(previous, { role: 'assistant', text }),
      }
      return { updated: true }
    }),
  )

  app.post('/api/shopping/catalog/approve', (request, reply) =>
    mutate(request, reply, async ({ session, previous, conflict, conversationId }) => {
      const input = recipeApprovalRequest
        .pick({ revision: true, proposalId: true })
        .safeParse(request.body)
      if (!input.success)
        return reply.code(400).send({ error: 'Đề xuất hoặc phiên bản giỏ không hợp lệ.' })
      const { revision, proposalId } = input.data
      const owner = conversationId ?? 'direct'
      if (session.appliedCartAdditions?.[proposalId] === owner) return { updated: false }
      const proposal = session.pendingCartAdditions[owner]
      if (revision !== previous.revision || proposal?.id !== proposalId) {
        return conflict('Đề xuất hoặc giỏ đã thay đổi. Hãy xem lại trước khi thêm.')
      }
      const result = await addCatalogItems(
        previous.catalogItems ?? [],
        proposal.items,
        readCatalogOffers,
      )
      if (result.error) return conflict(result.error)
      delete session.pendingCartAdditions[owner]
      session.appliedCartAdditions = Object.fromEntries([
        ...Object.entries(session.appliedCartAdditions ?? {}).slice(-(recentRequestLimit - 1)),
        [proposalId, owner],
      ])
      const text = 'Đã thêm các sản phẩm bạn xác nhận vào giỏ PAPA.'
      session.view = {
        ...previous,
        catalogItems: result.items,
        revision: revision + 1,
        reply: text,
      }
      return { updated: true }
    }),
  )

  app.post('/api/shopping/recipe/approve', (request, reply) =>
    mutate(request, reply, async ({ session, previous, conflict, conversationId }) => {
      const input = recipeApprovalRequest.safeParse(request.body)
      if (!input.success)
        return reply.code(400).send({ error: 'Đề xuất hoặc phiên bản giỏ không hợp lệ.' })
      const { revision, proposalId } = input.data
      const context = conversationId ? session.agentConversations?.[conversationId] : undefined
      const proposal = conversationId ? context?.proposal : session.recipeProposal
      if ((conversationId ? context?.lastApproval : session.lastRecipeApproval) === proposalId)
        return { updated: false }
      if (revision !== previous.revision || proposal?.id !== proposalId)
        return conflict('Đề xuất đã thay đổi. Hãy xem lại phương án mới nhất.')
      const result = await applyRecipeProposal(
        proposal,
        previous.catalogItems ?? [],
        readRecipeOffers,
        { acceptEstimated: input.data.acceptEstimated === true },
      )
      if (result.error) return conflict(result.error)
      const text =
        'Mình đã thêm phần nguyên liệu bạn duyệt vào giỏ hiện tại. Các món trong giỏ trước đó vẫn còn.'
      if (conversationId) {
        context.lastApproval = proposalId
        context.proposal = null
      } else {
        session.lastRecipeApproval = proposalId
        session.recipeProposal = null
      }
      session.view = {
        ...previous,
        catalogItems: result.items,
        activeRecipeProposalId: session.recipeProposal?.id ?? null,
        revision: revision + 1,
        reply: text,
        history: appendHistory(previous, { role: 'assistant', text }),
      }
      return { updated: true }
    }),
  )

  app.post('/api/shopping/branch', (request, reply) =>
    mutate(request, reply, async ({ id, session, previous, conflict }) => {
      const body = z
        .object({ revision: revisionSchema, branch: branchName.nullable() })
        .safeParse(request.body)
      if (!body.success)
        return reply.code(400).send({ error: 'Chi nhánh hoặc phiên bản giỏ không hợp lệ.' })
      if (!previous.plan || previous.revision !== body.data.revision) return conflict()
      if (
        !previous.sourceUnavailable &&
        previous.plan.alternatives?.some(
          (option) => option.kind === 'branch' && option.branch === body.data.branch,
        )
      ) {
        return conflict('Hãy chọn phương án đủ hàng bên dưới để PAPA kiểm tra lại giá và tồn.')
      }
      const state = { ...session.state, branch: body.data.branch }
      const source = state.branch ? await stock.sourceFor(id) : undefined
      let plan
      try {
        if (previous.plan.manuallyEdited)
          plan = await refreshEditedPlan(id, previous.plan, state, source)
        else {
          plan = await constructPlan(
            state,
            (items, options) => stock.read(id, items, { ...options, source }),
            {
              recipeIndex: previous.plan.recipeIndex,
              fresh: true,
            },
          )
        }
      } catch {
        return reply.code(503).send({ error: 'Chưa đọc được Abby để cập nhật chi nhánh.' })
      }
      if (!plan) return conflict('Abby chưa xác minh được các SKU đang có trong giỏ.')
      session.state = state
      session.pendingState = null
      const text =
        shortageReply(plan) ??
        (state.branch
          ? plan.branch?.outcome === 'listed'
            ? 'Abby ' + state.branch + ' có đủ số gói cho giỏ này.'
            : 'Chưa xác minh được toàn bộ giỏ ở Abby ' + state.branch + '.'
          : 'Mình đã chuyển giỏ sang xem tồn online.')
      session.view = {
        ...previous,
        state,
        plan,
        sourceUnavailable: false,
        mode: 'form',
        revision: previous.revision + 1,
        history: appendHistory(previous, { role: 'assistant', text }),
      }
      return { updated: true, confirmedBranch: state.branch }
    }),
  )

  app.post('/api/shopping/proposals/apply', (request, reply) =>
    mutate(request, reply, async ({ id, session, previous, conflict }) => {
      const body = z
        .object({ revision: revisionSchema, proposalId: z.string().min(1).max(90) })
        .safeParse(request.body)
      if (!body.success)
        return reply.code(400).send({ error: 'Phương án hoặc phiên bản giỏ không hợp lệ.' })
      if (
        session.lastApproval?.revision === body.data.revision &&
        session.lastApproval.proposalId === body.data.proposalId &&
        previous.revision === body.data.revision + 1
      )
        return { updated: false }
      if (previous.revision !== body.data.revision) return conflict()
      const option =
        !previous.sourceUnavailable &&
        previous.plan?.alternatives?.find((item) => item.id === body.data.proposalId)
      if (!option) return conflict('Phương án này không còn áp dụng cho giỏ hiện tại.')
      const state = { ...session.state, branch: option.branch }
      const source = await stock.sourceFor(id)
      let plan
      try {
        plan = await constructPlan(
          state,
          (items, options) => stock.read(id, items, { ...options, source }),
          {
            recipeIndex: option.recipeIndex,
            fresh: true,
          },
        )
      } catch {
        return reply
          .code(503)
          .send({ error: 'Chưa kiểm tra lại được dữ liệu Abby. Giỏ của bạn vẫn được giữ.' })
      }
      if (
        !plan.complete ||
        plan.branch?.outcome !== 'listed' ||
        !sameItems(option.items, plan.items, true)
      ) {
        let revised
        try {
          revised = await constructPlan(
            session.state,
            (items, options) => stock.read(id, items, { ...options, source }),
            {
              recipeIndex: previous.plan.recipeIndex,
              fresh: true,
            },
          )
        } catch {
          return reply
            .code(503)
            .send({ error: 'Chưa đọc được phương án mới từ Abby. Bạn có thể thử lại.' })
        }
        session.view = {
          ...previous,
          plan: revised,
          sourceUnavailable: false,
          revision: previous.revision + 1,
        }
        return {
          updated: true,
          error: 'Giá hoặc tồn đã đổi. Hãy xem lại phương án trước khi chọn.',
        }
      }
      session.lastApproval = {
        revision: previous.revision,
        proposalId: option.id,
        approvedAt: new Date().toISOString(),
      }
      session.state = state
      session.pendingState = null
      const text =
        option.kind === 'branch'
          ? 'Mình đã chuyển giỏ sang Abby ' + state.branch + ' theo lựa chọn của bạn.'
          : 'Mình đã cập nhật quy cách trong giỏ theo lựa chọn của bạn.'
      session.view = {
        ...previous,
        state,
        plan,
        sourceUnavailable: false,
        mode: 'form',
        revision: previous.revision + 1,
        history: appendHistory(previous, { role: 'assistant', text }),
      }
      return { updated: true }
    }),
  )

  if (stock.localTesting) {
    const scenarioId = z.enum(['compare', 'sold-out', 'restocked'])
    const fixture = z
      .array(
        z.object({
          branch: branchName,
          id: z
            .number()
            .int()
            .refine((id) => testItemIds.has(id)),
          quantity: z.number().int().min(0).max(999).nullable(),
        }),
      )
      .min(1)
      .max(testStockCellCount)
    const stockInput = z.union([
      fixture,
      z.object({ scenarioId, rows: fixture.length(testStockCellCount) }),
    ])
    app.post('/api/shopping/test-stock', async (request, reply) => {
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.ip))
        return reply.code(404).send()
      const id = guest(request, reply)
      const input = stockInput.safeParse(request.body)
      if (!input.success)
        return reply.code(400).send({ error: 'Chọn SKU, chi nhánh và số gói tồn thử hợp lệ.' })
      const batch = Array.isArray(input.data) ? { rows: input.data, scenarioId: null } : input.data
      if (
        batch.scenarioId &&
        new Set(batch.rows.map((row) => JSON.stringify([row.id, row.branch]))).size !==
          batch.rows.length
      ) {
        return reply
          .code(400)
          .send({ error: 'Kịch bản cần đủ mức tồn cho mỗi sản phẩm và chi nhánh thử.' })
      }
      await stock.setFixtures(id, batch.rows, batch.scenarioId)
      return reply.code(204).send()
    })
  }
  return {
    clearGuidedStock: stock.clearScenario,
    async applyGuidedStockTrial(recipient, watchId, stage) {
      if (!demoMode || (await watches.current?.(recipient, 'test'))?.id !== watchId) return null
      const snapshot = await watches.loadSnapshot(recipient, watchId)
      const branch = snapshot?.state?.branch
      const items = snapshot?.plan?.items
      const item = items?.find((product) => product.id === testItems[0].id && product.quantity >= 2)
      const otherBranch = branches.find((name) => name !== branch)
      if (
        !branch ||
        !otherBranch ||
        !item ||
        items.some((product) => !testItemIds.has(product.id) || product.quantity > 999)
      )
        return null
      const quantity =
        stage === 'enough' ? item.quantity : stage === 'partial' ? item.quantity - 1 : 0
      const rows = items.map((product) => ({
        branch,
        id: product.id,
        quantity: product.id === item.id ? quantity : product.quantity,
      }))
      if (stage === 'other-branch')
        rows.push({ branch: otherBranch, id: item.id, quantity: item.quantity })
      const changes = await stock.setFixtures(recipient, rows, null, { captureChanges: true })
      return { branch, otherBranch, itemId: item.id, quantity, required: item.quantity, changes }
    },
    async setGuidedStock(recipient, event) {
      if (!demoMode) return false
      const [brownie, eggs] = testItems
      if (event === 'prepare') {
        for (const [branch, quantity] of [
          ['Phan Huy Thực', 0],
          ['Nơ Trang Long', 0],
        ]) {
          await stock.set(recipient, branch, brownie.id, quantity)
          await stock.set(recipient, branch, eggs.id, 12)
        }
        return true
      }
      const watch = await watches.current?.(recipient, 'test')
      if (!watch) return false
      const snapshot = await watches.loadSnapshot(recipient, watch.id)
      const branch = snapshot?.state?.branch
      const items = snapshot?.plan?.items
      if (!branch || !items?.length) return false
      const target =
        event === 'stock-wrong'
          ? branch === 'Nơ Trang Long'
            ? 'Phan Huy Thực'
            : 'Nơ Trang Long'
          : branch
      for (const item of items)
        await stock.set(recipient, target, item.id, Math.max(3, item.quantity))
      return true
    },
    shoppingHistory: async (recipient) => listShoppingChats(await load(recipient)),
    async readShoppingCart(recipient, client) {
      if (client) await lockCart(client, recipient)
      const { view } = await load(recipient, client ?? pool)
      if (!hasCartItems(view)) return { revision: view.revision, status: 'empty', amountVnd: null }
      const amountVnd = evaluateSpend(view, null).merchandiseVnd
      return {
        revision: view.revision,
        status: amountVnd === null ? 'unavailable' : 'priced',
        amountVnd,
      }
    },
  }
}
