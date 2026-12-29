import { copyFileSync } from 'node:fs'

const skillPath = 'backend/modules/agent/skills/abby-shopping-artifacts/SKILL.md'

copyFileSync(
  new URL('../src/' + skillPath, import.meta.url),
  new URL('../dist/' + skillPath, import.meta.url),
)
const financeSkillPath = 'backend/modules/agent/skills/finance-follow-up/SKILL.md'
copyFileSync(
  new URL('../src/' + financeSkillPath, import.meta.url),
  new URL('../dist/' + financeSkillPath, import.meta.url),
)
