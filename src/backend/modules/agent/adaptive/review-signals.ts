export type ReviewMode = 'none' | 'memory' | 'skill' | 'both'

// Adapted from Hermes agent/turn_context.py::_tick_memory_nudge
// and agent/review_signals.py::skill_review_due. Counters are per conversation.
export function tickMemoryNudge(turns: number, interval: number, memoryAvailable: boolean) {
  if (interval <= 0 || !memoryAvailable) return { turns, due: false }
  const next = turns + 1
  return next >= interval ? { turns: 0, due: true } : { turns: next, due: false }
}

export function skillReviewDue(
  toolRounds: number,
  interval: number,
  skillManageAvailable: boolean,
) {
  return interval > 0 && skillManageAvailable && toolRounds >= interval
}

export function reviewMode(memoryDue: boolean, skillDue: boolean): ReviewMode {
  if (memoryDue) return skillDue ? 'both' : 'memory'
  return skillDue ? 'skill' : 'none'
}
