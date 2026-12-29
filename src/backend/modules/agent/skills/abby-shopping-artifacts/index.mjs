import { readFileSync } from 'node:fs'

export const ABBY_STOCK_ARTIFACT = 'abby-stock-check'
export const abbyShoppingSkill = readFileSync(new URL('./SKILL.md', import.meta.url), 'utf8')
  .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
  .trim()

export function createAbbyStockArtifact({ id, sku }) {
  return { kind: ABBY_STOCK_ARTIFACT, productId: id, sku }
}
