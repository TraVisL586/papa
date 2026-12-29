import { getProductOffers, normalize, searchProducts } from './abby.mjs'
import { branchStatus, readProductStock } from './stock.mjs'
import { createAbbyStockArtifact } from '../agent/skills/abby-shopping-artifacts/index.mjs'
import { outlets } from './journey.mjs'

const primary = 'Phan Huy Thực'
const areaBranches = [primary, 'Nơ Trang Long', 'Nguyễn Oanh', 'Thủ Đức']
const address = '74 Phan Huy Thực, phường Tân Hưng, TP.HCM'
const check = 'Kiểm tra Phan Huy Thực'
const scan = 'Rà thêm chi nhánh'
const productName = (product) => product.name + ' (' + product.sku + ')'
const choice = (product) => 'Chọn ' + productName(product)

function offer(products) {
  if (products.length !== 1)
    return {
      reply:
        'Abby có điểm Phan Huy Thực ở khu vực Quận 7, tại ' +
        address +
        '. ' +
        (products.length
          ? 'Bạn muốn mình kiểm tra món nào trong các sản phẩm vừa xem?'
          : 'Bạn muốn mình kiểm tra sản phẩm nào?'),
      actions: products.map(choice),
    }
  return {
    reply:
      'Abby có điểm Phan Huy Thực ở khu vực Quận 7, tại ' +
      address +
      '. Bạn muốn mình kiểm tra ' +
      productName(products[0]) +
      ' tại đây, hoặc rà thêm các chi nhánh Abby khác tại TP.HCM không?',
    actions: [check, scan],
  }
}

export async function branchChat(session, message, readStock, stockSource) {
  const input = message.normalize('NFC').trim()
  const text = normalize(input)
  if (/\bngoai abby\b/.test(text)) return null
  const area = /\b(?:quan\s*7|q\.?\s*7)\b/.test(text) && /chi nhanh|co so|cua hang|abby/.test(text)
  const entireSku = message
    .trim()
    .match(/^(?:(?:tìm|tra|xem)\s+)?(?:sku\s+)?(B\d{3,9})\s*[?.!]?$/iu)
  const namedSku = text.match(
    /^(?:tim|tra danh muc|xem san pham)\b[^\n]*?\b(?:ma|sku)\s+(b\d{3,9})\b/,
  )
  const stockQuestion = /\b(?:ton|chi nhanh|con hang|con khong|con bao nhieu)\b/.test(text)
  const catalogSku = entireSku?.[1] ?? (!stockQuestion ? namedSku?.[1] : undefined)
  const setQuery = stockQuestion
    ? undefined
    : text.match(
        /^(?:abby\s+)?(?:co (?:nhung|cac)|liet ke(?: cac| nhung)?)\s+set\s+(.+?)(?:\s+(?:nao|cua abby|o abby|tai abby))*[?.!]*$/,
      )?.[1]
  const namedCatalog =
    /^(?:tim|tra|xem)(?: them)?\s+(?:khuon|bot)\s+/.test(text) &&
    !stockQuestion &&
    !/\bngoai abby\b/.test(text)
      ? input
          .replace(/^\S+(?:\s+th[eê]m)?\s+/iu, '')
          .split(/[,;]|\s+(?:và )?giữ nguyên\b/iu)[0]
          .replace(/\s+(?:(?:của|ở|tại)\s+)?Abby[?.!]*$/iu, '')
          .trim()
      : null
  if (catalogSku || setQuery || namedCatalog) {
    try {
      const query = setQuery ?? namedCatalog
      const products = catalogSku
        ? await searchProducts(catalogSku.toUpperCase(), { sku: true })
        : await searchProducts(query)
      const category = setQuery ? 'set' : normalize(namedCatalog ?? '').split(' ')[0]
      const results = products.filter(
        (product) =>
          product.sku && (catalogSku || normalize(product.name).split(/\W+/).includes(category)),
      )
      if (!results.length)
        return {
          reply:
            'Mình chưa tìm thấy ' +
            (catalogSku ? 'SKU này' : setQuery ? `set ${setQuery}` : namedCatalog) +
            ' trong danh mục Abby.',
          results,
        }
      return {
        reply: `Mình tìm thấy ${results.length} ${catalogSku ? 'sản phẩm' : 'set'} trong danh mục Abby. Chọn món bạn thích và mình sẽ kiểm tồn ở chi nhánh bạn định ghé.`,
        results,
        artifact: createAbbyStockArtifact(results[0]),
      }
    } catch {
      return { reply: 'Chưa đọc được danh mục Abby. Bạn có thể thử lại.' }
    }
  }

  if (/\b(?:banh lam san|banh an lien|len gio|them vao gio|doi gio|lam\s+\d+\s+me)\b/.test(text))
    return null
  const { view } = session
  if (/\bgio\b.*\b(?:may|bao nhieu)\s+(?:me|ly|noi)\b/.test(text) && view.plan) {
    return { reply: `Giỏ ${view.plan.dish} đang có ${session.state.count} ${view.plan.unit}.` }
  }
  const knownBranch = outlets.find(([name]) =>
    new RegExp('\\b' + normalize(name) + '\\b').test(text),
  )?.[0]
  const changesStockBranch =
    knownBranch &&
    new RegExp(
      '^(?:con )?(?:o |tai )?(?:abby )?' + normalize(knownBranch) + '\\s+thi sao[?.!]*$',
    ).test(text)
  if (
    knownBranch &&
    (changesStockBranch || stockQuestion || /\b(?:kiem tra|con|het|co hang)\b/.test(text))
  ) {
    const recent = (view.history?.findLast((turn) => turn.results?.length)?.results ?? []).filter(
      (product) => product.sku,
    )
    const candidates = recent.length
      ? recent
      : [
          ...new Map(
            [...(view.plan?.items ?? []), ...(view.catalogItems ?? [])]
              .filter((product) => product.sku)
              .map((product) => [product.sku, product]),
          ).values(),
        ]
    const explicitSku = text.match(/\bb\d{3,9}\b/)?.[0]?.toUpperCase()
    const target = new RegExp(
      '\\s+(?:o|tai)\\s+(?:abby\\s+)?' + normalize(knownBranch) + '\\b',
    ).exec(text)
    const prefixLength =
      text.match(/^(?:(?:minh|toi|em) muon biet|kiem tra|tra ton|xem|tim)\s+/)?.[0].length ?? 0
    const stockSuffix =
      target &&
      text
        .slice(0, target.index)
        .match(/\s+(?:con (?:bao nhieu|khong|hang(?: khong)?)|co hang khong|het hang(?: chua)?)$/)
    const subject = target && input.slice(prefixLength, stockSuffix?.index ?? target.index).trim()
    const named = candidates.filter(
      (product) =>
        product.sku === explicitSku || text.includes(normalize(product.name).split(' – ')[0]),
    )
    const ordinal = text.match(
      /\b(?:set|mon|cai|san pham)\s+(?:thu\s+)?(dau tien|hai|ba|tu|nam|[1-5])\b/,
    )?.[1]
    const position = ['dau tien', 'hai', 'ba', 'tu', 'nam'].indexOf(ordinal)
    const referencesPrevious =
      /\b(?:(?:set|mon|cai|banh|san pham) (?:do|nay)|no)\b/.test(text) ||
      /^(?:set|mon|cai|banh|san pham) (?:o|tai)\s+/.test(text) ||
      new RegExp('^(?:con |o |tai |abby )*' + normalize(knownBranch) + '\\b').test(text)
    const product =
      named.length === 1
        ? named[0]
        : explicitSku
          ? null
          : ordinal
            ? recent[position >= 0 ? position : Number(ordinal) - 1]
            : referencesPrevious && candidates.length === 1
              ? candidates[0]
              : null
    const searchTerm =
      stockQuestion &&
      !referencesPrevious &&
      !ordinal &&
      !explicitSku &&
      !product &&
      subject &&
      !/^(?:ton|hang|gio)(?:\s|$)|\b(?:roi|sau do)\b/.test(normalize(subject))
        ? subject
        : null

    if (!product && !explicitSku && !searchTerm) {
      if (!referencesPrevious && !ordinal && !/^(?:kiem tra|xem|tra)\s+(?:ton|hang)\b/.test(text))
        return null
      return {
        reply: `Bạn muốn mình kiểm sản phẩm nào ở Abby ${knownBranch}?`,
        actions: candidates.map((item) => `Kiểm tra ${item.sku} ở ${knownBranch} còn không?`),
      }
    }
    try {
      const offers = product
        ? await getProductOffers([product.id])
        : explicitSku
          ? await searchProducts(explicitSku, { sku: true })
          : await searchProducts(searchTerm)
      const products = offers.filter(
        (offer) =>
          !offer.error && offer.sku && (searchTerm || offer.sku === (product?.sku ?? explicitSku)),
      )
      if (!products.length) {
        return {
          reply: searchTerm
            ? `Mình chưa tìm thấy ${searchTerm} trong danh mục Abby.`
            : 'Mình chưa xác minh được SKU này trong danh mục Abby.',
        }
      }
      const results = await readProductStock(products, {
        branch: knownBranch,
        readStock,
        source: stockSource,
      })
      return {
        reply: `Đây là kết quả kiểm tồn ${products.length === 1 ? `của ${products[0].sku}` : 'các món phù hợp'} tại Abby ${knownBranch}.`,
        results,
      }
    } catch {
      return {
        reply: `Mình chưa đọc được tồn kho của Abby ${knownBranch}. Bạn có thể gửi lại câu hỏi.`,
      }
    }
  }
  if (area) {
    const recent = (
      session.view.history?.findLast((turn) => turn.results?.length)?.results ?? []
    ).filter((product) => product.sku)
    const named = recent.filter(
      (product) => text.includes(normalize(product.sku)) || text.includes(normalize(product.name)),
    )
    const products = (named.length ? named : recent).slice(0, 5)
    session.branchLookup = { products }
    return offer(products)
  }

  const lookup = session.branchLookup
  if (!lookup?.products.length) return null
  const selected = lookup.products.filter(
    (product) => text.includes(normalize(product.sku)) || text.includes(normalize(product.name)),
  )
  const namedChoice = selected.length === 1 && !/\b(?:gia|bao nhieu|mua o dau)\b/.test(text)
  const wantsScan = /\b(?:ra|xem|kiem tra|tim)\s+them\b|(?:chi nhanh|co so)\s+khac/.test(text)
  const wantsCheck =
    /(?:kiem tra|tra|xem|thu|con hang|con khong).*phan huy thuc|phan huy thuc.*(?:con|ton)|^(?:co|ok|duoc|kiem tra di|xem giup minh|kiem tra|phan huy thuc|uh?|vang)(?:[,. ]+(?:kiem tra|xem)(?:\s+giup\s+(?:toi|minh))?)?[. !?]*$/.test(
      text,
    )
  if (!namedChoice && !wantsScan && !wantsCheck) return null

  if (namedChoice) lookup.products = selected
  if (lookup.products.length !== 1 || (namedChoice && !wantsScan && !wantsCheck))
    return offer(lookup.products)

  const [product] = lookup.products
  const branches = wantsScan ? areaBranches : [primary]
  try {
    const [offer] = await getProductOffers([product.id])
    if (!offer || offer.error || offer.sku !== product.sku) throw new Error('SKU unavailable')
    const inventories = await readStock([offer], { fresh: true })
    const checks = branches.map((branch) => ({
      ...branchStatus([{ ...offer, quantity: 1 }], inventories, branch).details[0],
      source: stockSource,
    }))
    const available = checks
      .filter((row) => row.outcome === 'listed')
      .map((row) => 'Abby ' + row.branch)
    const reply =
      'Mình đã kiểm tra ' +
      productName(offer) +
      (wantsScan ? ' tại các điểm Abby ở TP.HCM. ' : ' tại Abby ' + primary + '. ') +
      (available.length
        ? 'Bảng tồn xác nhận có hàng tại ' + available.join(', ') + '.'
        : checks.every((row) => row.outcome === 'short')
          ? 'Các điểm vừa kiểm tra đều báo hết hàng.'
          : 'Chưa xác minh được điểm có hàng từ bảng tồn chi nhánh.')
    return {
      reply,
      results: [{ ...offer, branchChecks: checks }],
      actions: wantsScan ? [] : [scan],
    }
  } catch {
    return {
      reply: 'Chưa đọc được dữ liệu Abby cho ' + productName(product) + '. Bạn có thể thử lại.',
      actions: [check, scan],
    }
  }
}
