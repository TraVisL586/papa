import { generateText, Output, stepCountIs } from 'ai'

export function agentErrorStatus(error) {
  const code = error?.lastError?.statusCode ?? error?.statusCode
  return Number.isInteger(code) ? code : undefined
}

export async function runAgentModel({
  stage,
  trace,
  timeoutMs,
  signal,
  maxSteps = 1,
  maxRetries = 0,
  schema,
  ...options
}) {
  const begin = performance.now()
  const deadline = AbortSignal.timeout(timeoutMs)
  let steps = 0
  const { output: customOutput, ...generateOptions } = options
  const hasCustomOutput = customOutput !== undefined
  const resolvedOutput = hasCustomOutput
    ? customOutput
    : schema
      ? Output.object({ schema })
      : undefined
  try {
    const result = await generateText({
      ...generateOptions,
      ...(resolvedOutput ? { output: resolvedOutput } : {}),
      maxRetries,
      stopWhen: stepCountIs(maxSteps),
      abortSignal: signal ? AbortSignal.any([deadline, signal]) : deadline,
      onStepFinish(step) {
        steps++
        trace?.event(stage + '.step', {
          step: steps,
          tools: step.toolCalls.map((call) => call.toolName),
          finish: step.finishReason,
        })
      },
    })
    const rawOutput = resolvedOutput ? result.output : result.text
    const output =
      !resolvedOutput && schema
        ? schema.parse(JSON.parse(rawOutput))
        : hasCustomOutput && schema
          ? schema.parse(rawOutput)
          : rawOutput
    trace?.event(stage + '.finish', {
      outcome: 'ok',
      elapsedMs: Math.round(performance.now() - begin),
      steps,
      inputTokens: result.totalUsage?.inputTokens,
      outputTokens: result.totalUsage?.outputTokens,
      finish: result.finishReason,
    })
    return output
  } catch (error) {
    trace?.event(stage + '.finish', {
      outcome: 'error',
      elapsedMs: Math.round(performance.now() - begin),
      steps,
      errorName: error?.name,
      statusCode: agentErrorStatus(error),
    })
    throw error
  }
}
