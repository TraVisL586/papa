import { productPackage } from './recipe-plan.mjs'
import { normalize } from './abby.mjs'

/** Compare published measures, never inferred density or guessed bundle counts. */
export function compareProductOffers(products) {
  const groups = new Map()
  const uncomparable = []
  for (const product of products) {
    const name = normalize(product.name)
    const ambiguous =
      /\b\d+\s*[x×*]\s*\d/.test(name) ||
      /\b(combo|loc|thung|set)\b/.test(name) ||
      (name.match(/\b\d+(?:[.,]\d+)?\s*(?:kg|g|grams?|ml|lit|l)\b/g)?.length ?? 0) > 1
    const size = ambiguous ? null : productPackage(product)
    if (!size || !Number.isFinite(product.price) || product.price < 0) {
      uncomparable.push({
        id: product.id,
        name: product.name,
        reason: ambiguous ? 'ambiguous_package' : !size ? 'unknown_package' : 'unknown_price',
      })
      continue
    }
    const baseAmount = size.unit === 'piece' ? 1 : 100
    const group = groups.get(size.unit) ?? { unit: size.unit, baseAmount, offers: [] }
    group.offers.push({
      id: product.id,
      sku: product.sku,
      name: product.name,
      price: product.price,
      online: product.online ?? null,
      packageAmount: size.amount,
      pricePerBase: Math.round((product.price / size.amount) * baseAmount * 100) / 100,
    })
    groups.set(size.unit, group)
  }
  for (const group of groups.values()) group.offers.sort((a, b) => a.pricePerBase - b.pricePerBase)
  return {
    currency: 'VND',
    groups: [...groups.values()],
    uncomparable,
    cartChanged: false,
    limitation:
      'Chỉ so giá theo quy cách; không xác nhận chất lượng tương đương, phù hợp công thức, tồn chi nhánh hay phí giao.',
  }
}
