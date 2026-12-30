export type ToolRiskClassification = {
  defaultTier: 'L0' | 'L1' | 'L3'
  hardLockedL3: boolean
  reason: string
}

const L3_VERB_RE =
  /(?:^|[_\-.:])(send|post|delete|remove|drop|destroy|purge|pay|transfer|charge|checkout|refund|publish|exec|execute|run_command|shell|terminal|bash|powershell|click|type_text|keystroke|submit|message|dm|email|mail|reply|forward|call|dial|open_app|open_target|launch|write_file|overwrite|rm|chmod|sudo|install|uninstall|unlock|lock|merge|eval|spawn|cmd|hotkey|press|withdraw|deposit|revoke|grant|share|invite|webhook)(?:$|[_\-.:])/i

const MUTATING_VERB_RE =
  /(?:^|[_\-.:])(create|update|edit|patch|put|toggle|turn_on|turn_off|write|add|set|modify|append|rename|move|reset|clear|archive|restore|enable|disable)(?:$|[_\-.:])/i

const READ_ONLY_VERB_RE =
  /(?:^|[_\-.:])(get|list|read|search|find|query|fetch|inspect|status|check|view|show|count|summary|stats|history|export_preview|now_playing|active_window|ui_tree|windows|clipboard_read)(?:$|[_\-.:])/i

export function classifyMcpToolRisk(input: {
  name: string
  description?: string
  annotations?: {
    readOnlyHint?: boolean
    destructiveHint?: boolean
    openWorldHint?: boolean
  }
}): ToolRiskClassification {
  const { name, annotations } = input

  if (annotations?.destructiveHint === true) {
    return {
      defaultTier: 'L3',
      hardLockedL3: true,
      reason: 'Tool declares destructiveHint=true in MCP metadata.',
    }
  }

  if (L3_VERB_RE.test(name)) {
    return {
      defaultTier: 'L3',
      hardLockedL3: true,
      reason: `Tool name "${name}" performs an external, destructive, financial, or OS-execution action.`,
    }
  }

  if (MUTATING_VERB_RE.test(name)) {
    return {
      defaultTier: 'L1',
      hardLockedL3: false,
      reason: `Tool name "${name}" mutates state; never auto-downgraded to L0 even if readOnlyHint is set.`,
    }
  }

  if (annotations?.readOnlyHint === true || READ_ONLY_VERB_RE.test(name)) {
    return {
      defaultTier: 'L0',
      hardLockedL3: false,
      reason: 'Read-only inspection tool safe for automatic execution.',
    }
  }

  return {
    defaultTier: 'L1',
    hardLockedL3: false,
    reason: 'Mutating local/reversible tool; defaults to prepare & confirm (L1).',
  }
}

export function extractToolTags(name: string, description: string, serverSlug: string): string[] {
  const tokens = `${serverSlug} ${name} ${description}`
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]+/g, ' ')
    .split(/[\s_-]+/)
    .filter((token) => token.length >= 2)
  return [...new Set(tokens)].slice(0, 24)
}
