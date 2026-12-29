import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createGateway } from 'ai'
import { resilientStream } from './resilient-stream.ts'

export function modelFromEnvironment(env: NodeJS.ProcessEnv = process.env, modelOverride?: string) {
  const provider = env.PAPA_AI_PROVIDER ?? 'gateway'
  const model = modelOverride ?? env.PAPA_AI_MODEL?.trim()
  if (!model) throw new Error('PAPA_AI_MODEL is required')
  if (provider === 'ollama' && env.NODE_ENV !== 'production') {
    return createOpenAI({ baseURL: 'http://127.0.0.1:11434/v1', apiKey: 'ollama' }).chat(model)
  }
  if (provider === 'google') {
    const apiKey = env.GOOGLE_GENERATIVE_AI_API_KEY?.trim()
    if (!apiKey) throw new Error('GOOGLE_GENERATIVE_AI_API_KEY is required')
    return resilientStream(createGoogleGenerativeAI({ apiKey })(model), 10000, () =>
      console.info(JSON.stringify({ event: 'google_stream_fallback', model })),
    )
  }
  if (provider === 'openai') {
    const apiKey = env.OPENAI_API_KEY?.trim()
    if (!apiKey) throw new Error('OPENAI_API_KEY is required')
    return createOpenAI({ apiKey }).responses(model)
  }
  if (provider === 'gateway') {
    const apiKey = env.AI_GATEWAY_API_KEY?.trim()
    if (!apiKey) throw new Error('AI_GATEWAY_API_KEY is required')
    return createGateway({ apiKey })(model)
  }
  throw new Error('Unknown PAPA_AI_PROVIDER')
}
