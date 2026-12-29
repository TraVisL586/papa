/**
 * Centralized feature flag gating for Interactive Demo Mode (`PAPA_DEMO_MODE=1`).
 * Never expose synthetic demo mutations on real-user production deployments without opting in.
 */
export function isDemoMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PAPA_DEMO_MODE === '1'
}

export function isLocalLoopback(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env.NODE_ENV !== 'production' &&
    ['127.0.0.1', 'localhost', '::1', undefined, ''].includes(env.HOST)
  )
}

/**
 * Local-only Finance ledger mutation endpoints (enabled when running Demo Mode locally
 * or explicitly opted in via `PAPA_FINANCE_DEMO=1` on a loopback non-production host).
 */
export function financeLocalDemoEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (isDemoMode(env)) return isLocalLoopback(env)
  const enabled = env.PAPA_FINANCE_DEMO === '1'
  if (enabled && !isLocalLoopback(env)) {
    throw new Error('PAPA_FINANCE_DEMO requires a local loopback app outside production')
  }
  return enabled
}

/**
 * Enables interactive Finance sandbox scenarios (Studio / Repayment simulation) under `PAPA_DEMO_MODE=1`.
 */
export function financeSandboxEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isDemoMode(env)
}

/**
 * Enables local-only synthetic branch stock testing when `PAPA_STOCK_DEMO=1` on loopback outside production.
 */
export function localStockDemoEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const enabled = env.PAPA_STOCK_DEMO === '1'
  if (enabled && !isLocalLoopback(env)) {
    throw new Error('PAPA_STOCK_DEMO requires a local loopback app outside production')
  }
  return enabled
}

/**
 * Enables live external catalog watching when explicitly opted in via `PAPA_WATCH_ABBY=1`.
 */
export function abbyWatchEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PAPA_WATCH_ABBY === '1'
}

/**
 * Enables Personal appointment trial/demo reminders when running in Demo Mode or via `PAPA_PERSONAL_DEMO=1`.
 */
export function personalDemoEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isDemoMode(env) || env.PAPA_PERSONAL_DEMO === '1'
}

/**
 * Uses shorter background worker polling (2s) in production when Demo Mode is enabled.
 */
export function fastDemoPolling(env: NodeJS.ProcessEnv = process.env): boolean {
  return isDemoMode(env) || env.PAPA_PERSONAL_DEMO === '1'
}
