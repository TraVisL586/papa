import { buildLanguageModel, type ProviderKind } from '../../byok/providers.ts'

export function modelFromEnvironment(env: NodeJS.ProcessEnv = process.env, modelOverride?: string) {
  const provider = (env.PAPA_AI_PROVIDER ?? 'google') as ProviderKind | 'gateway'
  const model = modelOverride ?? env.PAPA_AI_MODEL?.trim()
  if (!model) throw new Error('PAPA_AI_MODEL is required')
  if (provider === 'ollama') {
    if (env.NODE_ENV === 'production') {
      throw new Error('Local Ollama env fallback is disabled in production; use BYOK instead.')
    }
    return buildLanguageModel({ provider: 'ollama', model })
  }
  if (provider === 'google') {
    return buildLanguageModel({
      provider: 'google',
      model,
      apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
    })
  }
  if (provider === 'openai') {
    return buildLanguageModel({ provider: 'openai', model, apiKey: env.OPENAI_API_KEY })
  }
  if (provider === 'anthropic') {
    return buildLanguageModel({ provider: 'anthropic', model, apiKey: env.ANTHROPIC_API_KEY })
  }
  if (provider === 'openrouter') {
    return buildLanguageModel({ provider: 'openrouter', model, apiKey: env.OPENROUTER_API_KEY })
  }
  throw new Error(`Unsupported PAPA_AI_PROVIDER: ${String(provider)}`)
}
