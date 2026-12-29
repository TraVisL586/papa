export function rememberShoppingReturn(
  paymentId: string,
  href: string,
  storage: Storage = window.sessionStorage,
) {
  storage.setItem('papa:shopping-return:' + paymentId, href)
}

export function shoppingReturnHref(paymentId: string, storage?: Storage) {
  try {
    const saved = (storage ?? window.sessionStorage).getItem('papa:shopping-return:' + paymentId)
    if (saved) {
      const url = new URL(saved, window.location.origin)
      if (url.origin === window.location.origin) {
        if (url.pathname === '/' || url.pathname === '/mua-sam')
          return '/mua-sam' + url.search + '#gio'
      }
    }
  } catch {
    // Checkout remains accessible if the browser blocks session storage.
  }
  return '/mua-sam#gio'
}
