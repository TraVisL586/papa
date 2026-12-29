import { cartScope, invalidateRecipeWatches } from './watches.mjs'

export const cartCheckoutCaseId = (revision) => `shopping-rev-${revision}`
export const isCartCheckout = (payment) =>
  payment.case_kind === 'shopping' && payment.case_id.startsWith('shopping-rev-')

const quantities = (items) => (items ?? []).map(({ id, quantity }) => [id, quantity])

function unpaidItems(items, paidLines) {
  if (!paidLines?.length) return items
  const paidQuantities = new Map()
  for (const [id, quantity] of paidLines)
    paidQuantities.set(id, (paidQuantities.get(id) ?? 0) + quantity)
  let changed = false
  const remaining = items.flatMap((item) => {
    const used = Math.min(item.quantity, paidQuantities.get(item.id) ?? 0)
    if (!used) return [item]
    changed = true
    paidQuantities.set(item.id, paidQuantities.get(item.id) - used)
    return used === item.quantity ? [] : [{ ...item, quantity: item.quantity - used }]
  })
  return changed ? remaining : items
}

export async function rememberCartCheckout(client, recipient, conversation, paymentId) {
  const { view } = conversation
  const cartCheckout = {
    paymentId,
    plan: view.plan ? { dish: view.plan.dish, lines: quantities(view.plan.items) } : null,
    catalog: quantities(view.catalogItems),
  }
  await client.query('UPDATE shopping_conversations SET conversation = $2 WHERE recipient = $1', [
    recipient,
    JSON.stringify({ ...conversation, cartCheckout }),
  ])
}

export async function findPaidCartRevision(db, recipient, revision) {
  const caseId = cartCheckoutCaseId(revision)
  const {
    rows: [payment],
  } = await db.query(
    `SELECT id FROM test_payments
    WHERE recipient = $1 AND case_kind = 'shopping' AND case_id = $2 AND status = 'paid'
    ORDER BY created_at DESC LIMIT 1`,
    [recipient, caseId],
  )
  return payment && { id: payment.id, recipient, case_id: caseId }
}

// The caller holds the cart lock and has verified the payment.
export async function consumePaidCart(client, payment) {
  const {
    rows: [row],
  } = await client.query('SELECT conversation FROM shopping_conversations WHERE recipient = $1', [
    payment.recipient,
  ])
  const conversation = row?.conversation
  const view = conversation?.view
  if (!view) return
  const checkout = conversation.cartCheckout
  if (
    checkout
      ? checkout.paymentId !== payment.id
      : payment.case_id !== cartCheckoutCaseId(view.revision)
  )
    return

  const previousCatalog = view.catalogItems ?? []
  const catalogItems = checkout ? unpaidItems(previousCatalog, checkout.catalog) : []
  let plan = checkout ? view.plan : null
  if (plan && checkout.plan && checkout.plan.dish === plan.dish) {
    const items = unpaidItems(plan.items, checkout.plan.lines)
    if (items !== plan.items) {
      const total =
        plan.total === null || items.some((item) => !Number.isSafeInteger(item.price))
          ? null
          : items.reduce((sum, item) => sum + item.price * item.quantity, 0)
      const budget = view.state?.budget
      plan = items.length
        ? {
            ...plan,
            items,
            total,
            branch: null,
            alternatives: [],
            budgetResult:
              budget == null || total === null ? null : total <= budget ? 'within' : 'over',
          }
        : null
    }
  }
  const planChanged = plan !== view.plan && Boolean(view.plan)
  const changed =
    planChanged || (checkout ? catalogItems !== previousCatalog : previousCatalog.length > 0)
  if (!checkout && !changed) return

  delete conversation.cartCheckout
  if (changed) {
    conversation.view = { ...view, plan, catalogItems, revision: view.revision + 1 }
    if (!conversation.view.plan?.items?.length && !catalogItems.length)
      conversation.view.sourceUnavailable = false
  }
  await client.query('UPDATE shopping_conversations SET conversation = $2 WHERE recipient = $1', [
    payment.recipient,
    JSON.stringify(conversation),
  ])
  if (planChanged)
    await invalidateRecipeWatches(client, payment.recipient, cartScope(conversation.view))
}
