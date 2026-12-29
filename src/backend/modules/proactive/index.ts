export {
  PROACTIVE_NOTIFY_CHANNEL,
  SIGNAL_DISPATCH_QUEUE,
  BRIEFING_SYNTH_QUEUE,
  attachProactiveBoss,
  emitLifeSignal,
  notifyOwnerEvent,
  isUuid,
  type DbQueryable,
  type EmitLifeSignalInput,
  type EmitLifeSignalOptions,
  type NotifyEventExtras,
} from './signal-bus.ts'

export {
  AutonomyError,
  isHardLockedAction,
  describeActionClass,
  buildReceiptForAction,
  getPolicy,
  listPolicies,
  updatePolicy,
  createPreparedAction,
  applyL2AutoAction,
  approveAction,
  dismissAction,
  undoAction,
  snoozeAction,
  batchApproveActions,
  type CreatePreparedActionInput,
  type ApplyL2AutoActionInput,
} from './autonomy.ts'

export {
  isWithinQuietHours,
  readOwnerAttentionConfig,
  evaluateAttentionGate,
  recordAttentionDecision,
  listSilentLog,
  type EvaluateAttentionInput,
  type AttentionGateResult,
} from './attention-gate.ts'

export {
  runStudyDeadlineRipple,
  runExpenseBudgetRipple,
  runCalendarCommuteRainCascade,
  runWatcherTriggeredRipple,
  runMemoryCascade,
  purgeMemoryDerivedData,
  processSignal,
} from './ripple-engine.ts'

export {
  getVietnamDateString,
  getLiveWindowKey,
  synthesizeBriefing,
  getCurrentBriefing,
} from './briefing.ts'

export { buildEvidenceDigest, type EvidenceDigest } from './synthesizer.ts'

export { evaluateWorthActingOn, type JudgeOptions, type JudgeOutcome } from './triage-judge.ts'

export {
  GOAL_RECHECK_QUEUE,
  listGoals,
  createGoal,
  updateGoal,
  deleteGoal,
  evaluateGoalById,
  evaluateMatchingGoals,
  registerGoalsModule,
} from './goals.ts'

export {
  listOutboundChannels,
  createOutboundChannel,
  updateOutboundChannel,
  deleteOutboundChannel,
  testOutboundChannel,
  dispatchOutboundAlerts,
  formatOutboundMessage,
  type OutboundAlertPayload,
} from './outbound-delivery.ts'

export { redactSensitiveNotificationText, ingestOsNotifications } from './os-notifications.ts'

export {
  readRpdBudgetConfig,
  readOwnerBudgetSettings,
  updateOwnerAiUsageBudget,
  estimateModelUsageCost,
  getUtcDateString,
  getNextUtcMidnightIso,
  recordLlmRpdUsage,
  recordLlmUsageTokens,
  getOwnerRpdBudgetStatus,
  getOwnerAiUsageBudgetStatus,
  canConsumeBackgroundRpd,
  tryReserveBackgroundRpd,
  type LlmRpdPurpose,
  type OwnerBudgetSettings,
} from './rpd-budget.ts'

export { registerProactiveSse, type RegisterProactiveSseOptions } from './sse.ts'
export { registerProactiveModule, type RegisterProactiveOptions } from './routes.ts'
export { registerWatchersModule, runWatcherById, WATCHER_POLL_QUEUE } from './watchers.ts'
