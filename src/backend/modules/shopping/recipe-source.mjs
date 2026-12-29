import { createMarketSearch } from './market-search.mjs'

const publishers = [
  'savourydays.com',
  'cooky.vn',
  'dienmayxanh.com',
  'bepmina.vn',
  'vnexpress.net',
  'bepxua.vn',
  'allrecipes.com',
  'sallysbakingaddiction.com',
  'bbcgoodfood.com',
  'recipetineats.com',
  'kingarthurbaking.com',
]

function recipeUrl(value) {
  try {
    const url = new URL(value)
    const host = url.hostname.replace(/^www\./, '')
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      publishers.includes(host)
    ) {
      url.hash = ''
      return url.href
    }
  } catch {
    return null
  }
  return null
}

function plain(value) {
  return String(value ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim()
}

function recipeNodes(node) {
  if (Array.isArray(node)) return node.flatMap(recipeNodes)
  if (!node || typeof node !== 'object') return []
  if ([node['@type']].flat().some((type) => typeof type === 'string' && /(^|\/)Recipe$/.test(type)))
    return [node]
  return recipeNodes(node['@graph'])
}

export function parseRecipePage(html, url) {
  const scripts = html.matchAll(
    /<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi,
  )
  const recipes = []
  for (const [, json] of scripts) {
    let data
    try {
      data = JSON.parse(json.trim())
    } catch {
      continue
    }
    for (const node of recipeNodes(data)) {
      const name = plain(node.name).slice(0, 160)
      const ingredients = Array.isArray(node.recipeIngredient)
        ? node.recipeIngredient
            .filter((value) => typeof value === 'string')
            .map((value) => plain(value).slice(0, 200))
            .filter(Boolean)
        : []
      if (!name || ingredients.length < 2 || ingredients.length > 24) continue
      const yieldValue = [node.recipeYield].flat()[0]
      const yieldText =
        typeof yieldValue === 'object' && yieldValue !== null
          ? [yieldValue.value, yieldValue.unitText].filter(Boolean).join(' ')
          : plain(yieldValue)
      recipes.push({ name, url, yield: yieldText.slice(0, 100), ingredients })
    }
  }
  return recipes
}

async function readPage(url, fetcher, signal) {
  let page = url
  for (let redirect = 0; redirect < 3; redirect++) {
    const response = await fetcher(page, {
      redirect: 'manual',
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(4500)])
        : AbortSignal.timeout(4500),
    })
    if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
      await response.body?.cancel()
      page = recipeUrl(new URL(response.headers.get('location'), page).href)
      if (!page) return []
      continue
    }
    if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) {
      await response.body?.cancel()
      return []
    }
    const reader = response.body?.getReader()
    if (!reader) return []
    const decoder = new TextDecoder()
    let html = ''
    let bytes = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.length
        if (bytes > 2_000_000) return []
        html += decoder.decode(value, { stream: true })
      }
      return parseRecipePage(html + decoder.decode(), page)
    } finally {
      await reader.cancel()
    }
  }
  return []
}

export function createRecipeSource({
  token = process.env.BRAVE_SEARCH_API_KEY,
  tavilyToken = process.env.TAVILY_API_KEY,
  provider = process.env.PAPA_WEB_SEARCH_PROVIDER || (tavilyToken?.trim() ? 'tavily' : 'brave'),
  fetcher = fetch,
} = {}) {
  return async function findRecipes({ query, url }, { signal } = {}) {
    let pages
    if (url) {
      const allowed = recipeUrl(url)
      if (!allowed) return { status: 'unsupported_source', recipes: [] }
      pages = [allowed]
    } else if (provider === 'tavily') {
      const result = await createMarketSearch({ token, tavilyToken, provider, fetcher })(
        { query: query.slice(0, 220), purpose: 'recipe' },
        signal,
      )
      if (result.status === 'unavailable')
        return {
          status: 'search_unavailable',
          reason: result.reason,
          retryable: !['missing_key', 'access_denied'].includes(result.reason),
          recipes: [],
        }
      pages = [...new Set(result.items.map((row) => recipeUrl(row.url)).filter(Boolean))].slice(
        0,
        4,
      )
    } else {
      if (!token)
        return {
          status: 'search_unavailable',
          reason: 'missing_key',
          retryable: false,
          recipes: [],
        }
      const search = new URL('https://api.search.brave.com/res/v1/web/search')
      search.search = new URLSearchParams({
        q: query.slice(0, 220),
        country: 'ALL',
        search_lang: 'vi',
        count: '12',
      })
      try {
        const response = await fetcher(search, {
          headers: { Accept: 'application/json', 'X-Subscription-Token': token },
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(6000)])
            : AbortSignal.timeout(6000),
        })
        if (!response.ok)
          return {
            status: 'search_unavailable',
            reason:
              response.status === 429
                ? 'rate_limit'
                : response.status >= 500
                  ? 'provider_error'
                  : 'access_denied',
            retryable: response.status === 429 || response.status >= 500,
            recipes: [],
          }
        const data = await response.json()
        pages = [
          ...new Set((data.web?.results ?? []).map((row) => recipeUrl(row.url)).filter(Boolean)),
        ].slice(0, 4)
      } catch {
        return {
          status: 'search_unavailable',
          reason: signal?.aborted ? 'deadline' : 'network',
          retryable: !signal?.aborted,
          recipes: [],
        }
      }
    }
    const results = await Promise.all(
      pages.map((page) => readPage(page, fetcher, signal).catch(() => [])),
    )
    const recipes = results.flat().slice(0, 8)
    return {
      status: recipes.length ? 'found' : 'not_found',
      reason: recipes.length ? null : 'no_readable_recipe',
      retryable: true,
      recipes,
    }
  }
}
