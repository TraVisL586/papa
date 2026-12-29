import { createMCPClient } from '@ai-sdk/mcp'
import { modelFromEnvironment } from './harness/ai-provider.ts'
import { runAgentModel } from './harness/runtime.mjs'

export { modelFromEnvironment }

export async function generateScopedText({
  url,
  scope,
  model,
  instructions,
  prompt,
  toolNames,
  requiredTool,
  trace,
}) {
  const client = await createMCPClient({
    transport: { type: 'http', url, headers: { 'x-papa-turn': scope } },
  })
  try {
    const available = await client.tools()
    if (!toolNames.every((name) => Object.hasOwn(available, name))) {
      throw new Error('Scoped MCP tools unavailable')
    }
    const tools = Object.fromEntries(toolNames.map((name) => [name, available[name]]))
    return await runAgentModel({
      model,
      system: instructions,
      prompt,
      tools,
      trace,
      stage: 'agent.mcp',
      maxSteps: requiredTool ? 2 : 7,
      timeoutMs: 45_000,
      maxRetries: 0,
      prepareStep: requiredTool
        ? ({ stepNumber }) => ({
            toolChoice: stepNumber === 0 ? { type: 'tool', toolName: requiredTool } : 'none',
          })
        : undefined,
    })
  } finally {
    await client.close()
  }
}
