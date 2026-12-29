import { randomUUID } from 'node:crypto'
import { getProductOffers, normalize, uniqueCatalogProducts } from './abby.mjs'

const units = {
  kg: ['g', 1000],
  gram: ['g', 1],
  grams: ['g', 1],
  g: ['g', 1],
  l: ['ml', 1000],
  lit: ['ml', 1000],
  ml: ['ml', 1],
  qua: ['piece', 1],
  trai: ['piece', 1],
  cai: ['piece', 1],
  egg: ['piece', 1],
  eggs: ['piece', 1],
}

function measure(match) {
  if (!match) return null
  const fraction = match[1].replace(',', '.').split('/').map(Number)
  const amount = fraction.length === 2 ? fraction[0] / fraction[1] : fraction[0]
  const [unit, multiplier] = units[match[2]]
  return Number.isFinite(amount) && amount > 0 ? { unit, amount: amount * multiplier } : null
}

function need(raw) {
  const text = normalize(raw).replace(/½/g, '1/2').replace(/¼/g, '1/4').replace(/¾/g, '3/4').trim()
  const unitsPattern = '(grams?|kg|ml|lit|g|l|qua|trai|cai|eggs?)'
  const numeric = '(\\d+\\/\\d+|\\d+(?:[.,]\\d+)?)'
  return measure(
    text.match(new RegExp('^' + numeric + '\\s*' + unitsPattern + '\\b')) ??
      text.match(new RegExp('\\(\\s*' + numeric + '\\s*' + unitsPattern + '\\s*\\)')),
  )
}

function pack(product) {
  if (product.pack && /\btrung\b/.test(normalize(product.name)))
    return { unit: 'piece', amount: product.pack }
  return measure(
    normalize(product.name).match(/\b(\d+(?:[.,]\d+)?)\s*(grams?|kg|ml|lit|g|l|qua|trai|cai)\b/),
  )
}

export { pack as productPackage }

function words(value) {
  return normalize(value)
    .replace(/\bbo nhat\b/g, 'bo lat')
    .replace(/\bduong xay\b/g, 'duong bot')
    .replace(/\byen mach can dep\b/g, 'yen mach can det')
    .replace(/\bca[\s-]+cao\b/g, 'cacao')
    .replace(/\bso[\s-]*co[\s-]*la\b/g, 'socola')
    .replace(/\b(?:va[\s-]+ni|vanilla)\b/g, 'vani')
    .replace(/\b(?:nguyen chat|loai|dung de lam banh)\b/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

export function matchesRecipeIngredient(product, ingredient) {
  const title = normalize(product.name)
  const raw = normalize(ingredient.raw ?? '')
  const required = need(raw)
  const size = pack(product)
  if (required && size && required.unit !== size.unit) return false
  if (
    !product.sku ||
    /\b(?:khuon|phoi|khuay|cay can|coc dong|thia dong|hop dung|set nguyen lieu|dung cu)\b/.test(
      title,
    )
  )
    return false
  if (/\b(?:rolled oats|yen mach can de[tp])\b/.test(raw) && !/\byen mach can de[tp]\b/.test(title))
    return false
  if (/\b(?:unsalted butter|bo lat|bo nhat)\b/.test(raw) && !/\bbo (?:lat|nhat)\b/.test(title))
    return false
  if (
    /\b(?:confectioners|powdered sugar|icing sugar|duong bot)\b/.test(raw) &&
    !/\bduong (?:bot|xay)\b/.test(title)
  )
    return false
  const terms = words(ingredient.query)
  const productWords = words(title)
  const withoutForm = (value) =>
    value
      .join(' ')
      .replace(/^(?:bot|tinh chat|chiet xuat|huong lieu|huong) /, '')
      .split(' ')
  const ingredientWords = withoutForm(terms)
  const productKind = withoutForm(productWords)
  return (
    terms.length > 0 &&
    ingredientWords[0] === productKind[0] &&
    terms.every((term) => productWords.includes(term))
  )
}

export function hasPantryIngredient(row, pantry, pantryAmounts = []) {
  if (pantryAmounts.some((fact) => fact.ingredientId === row.id)) return false
  return pantry.some((item) => {
    const known = words(item).join(' ')
    return Boolean(known) && [row.name, row.query].some((value) => words(value).join(' ') === known)
  })
}

/**
 * @param {any} recipe
 * @param {{search?: Function, pantry: string[], pantryAmounts?: {ingredientId: string, amount: number, unit: string}[], servings: number | null, scale: number, selectionByIngredient?: Map<string, any[] | null>, alternativesByIngredient?: Map<string, any[]>}} options
 */
export async function createRecipeProposal(
  recipe,
  {
    search,
    pantry,
    pantryAmounts = [],
    servings,
    scale,
    selectionByIngredient,
    alternativesByIngredient,
  },
) {
  const baseServings = Number(
    normalize(recipe.yield).match(/^\s*(\d+)(?:\s*(?:phan|servings?|people))?\s*$/)?.[1],
  )
  const multiplier = servings && baseServings ? servings / baseServings : scale
  const unknownScale = Boolean(servings && !baseServings)
  const alreadyHave = (row) => hasPantryIngredient(row, pantry, pantryAmounts)
  const queries = [
    ...new Set(recipe.ingredients.filter((row) => !alreadyHave(row)).map((row) => row.query)),
  ]
  const catalog =
    queries.length && search ? await search(queries).catch(() => new Map()) : new Map()
  const rows = recipe.ingredients.map((row) => {
    const { raw, name, query } = row
    const required = recipe.verified === false && recipe.estimated !== true ? null : need(raw)
    const amount =
      required && !unknownScale ? Math.round(required.amount * multiplier * 100) / 100 : null
    const pantryFact = pantryAmounts.find((fact) => fact.ingredientId === row.id)
    const pantryConversionUnknown = Boolean(
      pantryFact && (!required || pantryFact.unit !== required.unit),
    )
    const pantryAmount =
      !pantryConversionUnknown && Number.isFinite(pantryFact?.amount) && pantryFact.amount >= 0
        ? pantryFact.amount
        : 0
    const missingAmount =
      amount === null ? null : Math.max(0, Math.round((amount - pantryAmount) * 100) / 100)
    const base = {
      name,
      raw,
      amount,
      unit: required?.unit ?? null,
      pantryAmount,
      missingAmount,
      pantryConversionUnknown,
    }
    if (alreadyHave(row)) return { ...base, status: 'pantry' }
    if (amount !== null && !pantryConversionUnknown && missingAmount === 0)
      return { ...base, status: 'pantry' }
    const offers = selectionByIngredient ? selectionByIngredient.get(row.id) : catalog.get(query)
    if (!Array.isArray(offers)) return { ...base, status: 'unavailable' }
    const candidates = uniqueCatalogProducts(
      offers.filter((product) => matchesRecipeIngredient(product, row)),
    )
    if (!candidates.length) return { ...base, status: 'missing' }
    const options = candidates.flatMap((product) => {
      const size = pack(product)
      if (
        !missingAmount ||
        pantryConversionUnknown ||
        !size ||
        size.unit !== required.unit ||
        product.online !== true ||
        !Number.isFinite(product.price)
      )
        return []
      const quantity = Math.ceil(missingAmount / size.amount)
      return quantity <= 30
        ? [
            {
              product,
              quantity,
              packageAmount: size.amount,
              subtotal: quantity * product.price,
              reason: `Quy cách ${size.amount} ${size.unit === 'piece' ? 'đơn vị' : size.unit}, số gói bên dưới đủ lượng còn thiếu.`,
            },
          ]
        : []
    })
    options.sort((left, right) => left.subtotal - right.subtotal || left.quantity - right.quantity)
    const product = options[0]?.product ?? candidates[0]
    const otherProducts = uniqueCatalogProducts([
      product,
      ...options.map((option) => option.product),
      ...candidates,
      ...(alternativesByIngredient?.get(row.id) ?? []).filter((offer) =>
        matchesRecipeIngredient(offer, row),
      ),
    ])
      .slice(1, 5)
      .map(({ sku, name, url }) => ({ sku, name, url }))
    return options.length
      ? { ...base, ...options[0], otherProducts, status: 'ready' }
      : { ...base, product, otherProducts, status: 'unconfirmed' }
  })
  const groups = new Map()
  for (const row of rows.filter((row) => row.status === 'ready')) {
    const key = JSON.stringify([row.product.id, row.unit, row.packageAmount])
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  for (const group of groups.values()) {
    let coveredAmount = 0
    let allocatedPackets = 0
    for (const row of group) {
      coveredAmount += row.missingAmount
      const packets = Math.ceil(coveredAmount / row.packageAmount)
      row.quantity = packets - allocatedPackets
      row.subtotal = row.quantity * row.product.price
      allocatedPackets = packets
    }
    if (allocatedPackets > 30) {
      for (const row of group) {
        row.status = 'unconfirmed'
        delete row.quantity
        delete row.subtotal
      }
    } else {
      const last = group.at(-1)
      last.leftover =
        Math.round((allocatedPackets * last.packageAmount - coveredAmount) * 100) / 100
    }
  }
  return {
    id: randomUUID(),
    name: recipe.name,
    url: recipe.url,
    yield: recipe.yield,
    scale: multiplier,
    verified: recipe.verified !== false,
    estimated: recipe.verified === false && recipe.estimated === true,
    steps: recipe.steps ?? [],
    assumptions: recipe.assumptions ?? [],
    servings: servings ?? null,
    unknownScale,
    pantry,
    pantryAmounts,
    recipe,
    rows,
    subtotal: rows.reduce((total, row) => total + (row.subtotal ?? 0), 0),
  }
}

export async function applyRecipeProposal(
  proposal,
  existing,
  readOffers = getProductOffers,
  { acceptEstimated = false } = {},
) {
  if (proposal.verified === false && !(proposal.estimated === true && acceptEstimated)) {
    return {
      error:
        'Công thức chưa đối chiếu nguồn. Hãy xem và duyệt rõ định lượng ước tính trước khi thêm giỏ.',
    }
  }
  const ready = proposal.rows.filter((row) => row.status === 'ready')
  if (
    proposal.recipe?.ingredients &&
    proposal.rows.some(
      (row, index) =>
        row.status === 'ready' &&
        (!proposal.recipe.ingredients[index] ||
          !matchesRecipeIngredient(row.product, proposal.recipe.ingredients[index])),
    )
  ) {
    return {
      error:
        'Một số sản phẩm cần được tra lại theo nguyên liệu. Bạn hãy yêu cầu cập nhật công thức trước khi thêm giỏ.',
    }
  }
  if (!ready.length) return { error: 'Chưa có nguyên liệu đủ thông tin để thêm vào giỏ.' }
  const ids = [...new Set(ready.map((row) => row.product.id))]
  let offers
  try {
    offers = await readOffers(ids, { fresh: true })
  } catch {
    return { error: 'Chưa đối chiếu lại được Abby. Bạn có thể thử lại.' }
  }
  const byId = new Map(offers.map((offer) => [offer.id, offer]))
  const items = new Map(existing.map((item) => [item.id, item]))
  for (const row of ready) {
    const offer = byId.get(row.product.id)
    const size = offer && !offer.error ? pack(offer) : null
    if (
      !size ||
      size.amount !== row.packageAmount ||
      size.unit !== row.unit ||
      offer.sku !== row.product.sku ||
      offer.price !== row.product.price ||
      offer.online !== true
    ) {
      return {
        error:
          'Giá, tồn online hoặc quy cách đã đổi. Hãy nhắn “kiểm tra lại công thức này” để lấy phương án mới.',
      }
    }
    const current = items.get(offer.id)
    const quantity = (current?.quantity ?? 0) + row.quantity
    if (quantity > 30) return { error: 'Số lượng tối đa là 30 đơn vị cho mỗi sản phẩm.' }
    items.set(offer.id, { ...current, ...offer, quantity })
  }
  return { items: [...items.values()] }
}
