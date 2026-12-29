export function agentBudget(env: NodeJS.ProcessEnv = process.env) {
  const requested = Number(env.PAPA_CHAT_TIMEOUT_MS ?? 180000)
  const totalMs =
    Number.isFinite(requested) && requested >= 30000 && requested <= 300000 ? requested : 180000
  return { totalMs, finalAnswerMs: 20000 }
}
