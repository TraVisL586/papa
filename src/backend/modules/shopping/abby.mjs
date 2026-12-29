const base = 'https://abby.vn'
const cache = new Map()

/** @template {{ id: number, sku?: string }} Product @param {Product[]} products */
export function uniqueCatalogProducts(products) {
  const seen = new Set()
  return products.filter((product) => {
    const key = product.sku ? product.sku.toUpperCase() : product.id
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function plain(value = '') {
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (_, code) => {
      const point = code.startsWith('x') ? parseInt(code.slice(1), 16) : Number(code)
      return point <= 0x10ffff ? String.fromCodePoint(point) : ''
    })
    .replace(
      /&(?:amp|nbsp|quot|apos);/g,
      (part) => ({ '&amp;': '&', '&nbsp;': ' ', '&quot;': '"', '&apos;': "'" })[part],
    )
    .replace(/\s+/g, ' ')
    .trim()
}

export const normalize = (value) =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')

export function canonicalAbbySearchQuery(query = '') {
  return String(query ?? '')
    .replace(/\bca[\s-]+cao\b/gi, 'cacao')
    .replace(/\bs[oô](?:[\s-]*c[oô][\s-]*la)\b/gi, 'socola')
    .replace(/\bva[\s-]+ni\b/gi, 'vani')
    .replace(/\bbơ[\s-]+lạt\b/gi, 'bơ nhạt')
    .replace(/\s+/g, ' ')
    .trim()
}

export function parseInventory(html) {
  const timestamp = html.match(/Cập nhật lần cuối:\s*(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})/)
  const rows = Array.from(
    html.matchAll(
      /<td\b[^>]*class=["'][^"']*\boutlet-name\b[^"']*["'][^>]*>([\s\S]*?)<\/td>\s*<td\b[^>]*class=["'][^"']*\binventory-status\b[^"']*["'][^>]*>([\s\S]*?)<\/td>/gi,
    ),
  )
  const updatedAt = timestamp
    ? `${timestamp[3]}-${timestamp[2]}-${timestamp[1]}T${timestamp[4]}:${timestamp[5]}:00+07:00`
    : null
  const branches = {}
  for (const [, name, statusText] of rows) {
    const branch = plain(name)
    if (!normalize(branch).startsWith('abby ')) continue
    const label = plain(statusText)
    const number = label.match(/(?:chỉ )?còn\s+(\d+)/i)
    const quantity = number ? Number(number[1]) : null
    const available =
      /hết hàng/i.test(label) || quantity === 0
        ? false
        : /còn hàng|còn\s+\d+/i.test(label)
          ? true
          : null
    branches[normalize(branch)] = { name: branch, label, available, quantity }
  }
  return { updatedAt, branches }
}

async function request(url, format, { fresh = false } = {}) {
  const key = url.toString()
  const saved = cache.get(key)
  if (!fresh && saved && saved.expires > Date.now()) return saved.promise
  if (cache.size >= 100) cache.delete(cache.keys().next().value)
  const promise = (async () => {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(8000),
      headers: {
        Accept: format === 'json' ? 'application/json' : 'text/html',
        'User-Agent': 'MuaTheoMonPrototype/0.1',
      },
    })
    if (!response.ok) throw new Error(`Abby HTTP ${response.status}`)
    const data = format === 'json' ? await response.json() : await response.text()
    return { data, readAt: new Date().toISOString() }
  })()
  const entry = { promise, expires: Date.now() + 60_000 }
  cache.set(key, entry)
  promise.catch(() => {
    if (cache.get(key) === entry) cache.delete(key)
  })
  return promise
}

export async function getProducts(ids, options) {
  if (!ids.length) return []
  const url = new URL('/wp-json/wc/store/v1/products', base)
  url.search = new URLSearchParams({
    include: ids.join(','),
    per_page: String(ids.length),
    _fields: 'id,sku,name,permalink,prices,is_in_stock,images',
  })
  return readCatalog(url, options)
}

export async function getProductOffers(ids, options) {
  const products = new Map((await getProducts(ids, options)).map((row) => [row.id, row]))
  return ids.map((id) => {
    const offer = products.get(id)
    return offer
      ? { ...offer, pack: { 561181: 1, 477036: 10 }[id] ?? null }
      : { id, error: 'SKU_UNAVAILABLE', readAt: null }
  })
}

export async function searchProducts(query, { sku = false } = {}) {
  const fetchByQuery = async (term) => {
    const url = new URL('/wp-json/wc/store/v1/products', base)
    url.search = new URLSearchParams({
      [sku ? 'sku' : 'search']: term,
      per_page: '5',
      _fields: 'id,sku,name,permalink,prices,is_in_stock,images',
    })
    const products = await readCatalog(url)
    return sku ? products.filter((product) => product.sku === term) : products
  }
  const products = await fetchByQuery(query)
  if (sku || products.length) return products
  const canonical = canonicalAbbySearchQuery(query)
  if (
    canonical &&
    canonical.toLowerCase() !==
      String(query ?? '')
        .trim()
        .toLowerCase()
  ) {
    return fetchByQuery(canonical)
  }
  return products
}

async function readCatalog(url, options) {
  const { data, readAt } = await request(url, 'json', options)
  if (!Array.isArray(data)) throw new Error('Unexpected catalog format')
  return data.flatMap((row) => {
    const link = new URL(row.permalink, base)
    if (link.origin !== base || !link.pathname.startsWith('/s/')) return []
    const priceString = row.prices?.price
    const decimals = row.prices?.currency_minor_unit
    const price =
      row.prices?.currency_code === 'VND' &&
      /^\d+$/.test(priceString ?? '') &&
      Number.isInteger(decimals) &&
      Number.isSafeInteger(Number(priceString))
        ? Number(priceString) / 10 ** decimals
        : null
    const image = row.images?.[0]?.thumbnail
    return [
      {
        id: row.id,
        sku: row.sku,
        name: plain(row.name),
        url: link.href,
        price,
        readAt,
        online: typeof row.is_in_stock === 'boolean' ? row.is_in_stock : null,
        image: typeof image === 'string' && image.startsWith('https://') ? image : null,
      },
    ]
  })
}

export async function getInventory(product, options) {
  const { data, readAt } = await request(new URL(product.url), 'html', options)
  return { ...parseInventory(data), readAt }
}
