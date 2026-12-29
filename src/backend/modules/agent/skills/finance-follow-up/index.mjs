import { readFileSync } from 'node:fs'
export const financeFollowUpSkill = readFileSync(new URL('./SKILL.md', import.meta.url), 'utf8')
  .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
  .trim()
