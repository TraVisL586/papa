import { isIP } from 'node:net'

function publicUrl(value) {
  try {
    const url = new URL(value)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port)
      return null
    if (
      isIP(url.hostname.replace(/^\[|\]$/g, '')) ||
      !url.hostname.includes('.') ||
      /(^|\.)(localhost|local|internal|test|invalid)$/.test(url.hostname)
    )
      return null
    return url.href
  } catch {
    return null
  }
}

const plain = (value) =>
  typeof value === 'string'
    ? value
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : ''

export function normalizeMarketResult(value, input) {
  const items = []
  const urls = new Set()
  for (const row of Array.isArray(value?.items) ? value.items : []) {
    const url = publicUrl(row?.url)
    const title = plain(row?.title).slice(0, 180)
    if (!url || !title || urls.has(url)) continue
    urls.add(url)
    items.push({
      title,
      url,
      description: plain(row.description).slice(0, 650),
      source: 'web',
      price: null,
      stock: 'unverified',
      distance: null,
    })
    if (items.length === 5) break
  }
  const unavailable = value?.status === 'unavailable'
  const reasons = [
    'missing_key',
    'access_denied',
    'rate_limit',
    'provider_error',
    'network',
    'invalid_response',
  ]
  return {
    ...input,
    status: items.length ? 'found' : unavailable ? 'unavailable' : 'not_found',
    reason: unavailable ? (reasons.includes(value.reason) ? value.reason : 'provider_error') : null,
    readAt: new Date().toISOString(),
    items,
  }
}

export function createMarketSearch({
  token = process.env.BRAVE_SEARCH_API_KEY,
  tavilyToken = process.env.TAVILY_API_KEY,
  provider = process.env.PAPA_WEB_SEARCH_PROVIDER || (tavilyToken?.trim() ? 'tavily' : 'brave'),
  fetcher = fetch,
} = {}) {
  return async (input, signal) => {
    if (!['tavily', 'brave'].includes(provider))
      return { status: 'unavailable', reason: 'invalid_response', items: [] }
    const apiKey = provider === 'tavily' ? tavilyToken : token
    if (!apiKey?.trim()) return { status: 'unavailable', reason: 'missing_key', items: [] }
    const url = new URL(
      provider === 'tavily'
        ? 'https://api.tavily.com/search'
        : 'https://api.search.brave.com/res/v1/web/search',
    )
    const context =
      input.purpose === 'recipe'
        ? 'công thức nguyên liệu'
        : input.purpose === 'stores'
          ? 'cửa hàng nơi bán'
          : input.purpose === 'ideas'
            ? 'mua ăn ngay'
            : 'mua sản phẩm'
    const query = [input.query, input.area, context].filter(Boolean).join(' ')
    if (provider === 'brave')
      url.search = new URLSearchParams({
        q: query,
        country: 'ALL',
        search_lang: 'vi',
        count: '8',
        safesearch: 'moderate',
      })
    try {
      const response = await fetcher(url, {
        ...(provider === 'tavily'
          ? {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${apiKey.trim()}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                query,
                search_depth: 'basic',
                auto_parameters: false,
                max_results: 8,
                include_answer: false,
                include_raw_content: false,
                include_images: false,
              }),
            }
          : { headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey.trim() } }),
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(6000)])
          : AbortSignal.timeout(6000),
      })
      if (!response.ok) {
        await response.body?.cancel()
        return {
          status: 'unavailable',
          reason: [429, 432, 433].includes(response.status)
            ? 'rate_limit'
            : response.status >= 500
              ? 'provider_error'
              : 'access_denied',
          items: [],
        }
      }
      const data = await response.json()
      const results = provider === 'tavily' ? data?.results : data?.web?.results
      if (
        !Array.isArray(results) ||
        results.some((row) => !row || typeof row.url !== 'string' || typeof row.title !== 'string')
      ) {
        return { status: 'unavailable', reason: 'invalid_response', items: [] }
      }
      return {
        status: 'found',
        items: results.map((row) => ({
          title: row.title,
          url: row.url,
          description: provider === 'tavily' ? row.content : row.description,
        })),
      }
    } catch {
      signal?.throwIfAborted()
      return { status: 'unavailable', reason: 'network', items: [] }
    }
  }
}
