export {
  ACTION_CLASS_CATALOG,
  ACTION_STATUSES,
  ATTENTION_DECISIONS,
  AUTONOMY_MODES,
  AUTONOMY_TIERS,
  DEFAULT_QUIET_HOURS,
  DEMO_SCENARIO_IDS,
  isHardLockedActionClass,
  L3_HARD_LOCKED_ACTIONS,
  LIFE_DOMAINS,
  RISK_LEVELS,
  SIGNAL_SEVERITIES,
  type ActionClassDefinition,
  type ActionLedgerItem,
  type ActionStatus,
  type AttentionDecision,
  type AutonomyMode,
  type AutonomyPolicy,
  type AutonomyTier,
  type BriefingItem,
  type BriefingPulse,
  type DemoScenarioId,
  type HardLockedAction,
  type LifeDomain,
  type ProactiveBriefing,
  type ProactiveSseEvent,
  type PromotionOffer,
  type QuietHours,
  type RiskLevel,
  type SignalSeverity,
  type SilentLogEntry,
} from '../../../../shared/proactive'

export interface DemoStatus {
  enabled: boolean
  email?: string
  displayName?: string
  activeScenario?: import('../../../../shared/proactive').DemoScenarioId | null
}
