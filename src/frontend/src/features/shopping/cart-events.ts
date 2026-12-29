export const shoppingChangeKey = 'papa:shopping-change'
export const abbyTrialCartReadyEvent = 'papa-demo-abby-cart-ready'
export const abbyTrialNoticeEvent = 'papa-demo-abby-trial-notice'
export const abbyTrialResumeKey = (accountId: string) => 'papa-demo-watch-resumed:' + accountId

export function hasBrownieTrialCart(plan?: { items?: { sku: string; quantity: number }[] } | null) {
  return Boolean(
    plan?.items?.some((item) => item.sku === 'B12191' && item.quantity >= 2) &&
    plan.items.every((item) => ['B12191', 'B5217'].includes(item.sku)),
  )
}

export function notifyShoppingChanged() {
  try {
    localStorage.setItem(shoppingChangeKey, crypto.randomUUID())
  } catch {
    /* Storage can be disabled. */
  }
  window.dispatchEvent(new Event(shoppingChangeKey))
}
