import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import path from 'node:path'

const srcSkillsDir = path.resolve(
  new URL('../src/backend/modules/agent/skills', import.meta.url).pathname.replace(
    /^\/([A-Za-z]:)/,
    '$1',
  ),
)
const distSkillsDir = path.resolve(
  new URL('../dist/backend/modules/agent/skills', import.meta.url).pathname.replace(
    /^\/([A-Za-z]:)/,
    '$1',
  ),
)

if (existsSync(srcSkillsDir)) {
  for (const entry of readdirSync(srcSkillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const srcFile = path.join(srcSkillsDir, entry.name, 'SKILL.md')
    if (!existsSync(srcFile)) continue
    const destDir = path.join(distSkillsDir, entry.name)
    mkdirSync(destDir, { recursive: true })
    copyFileSync(srcFile, path.join(destDir, 'SKILL.md'))
  }
}
