import type { FastifyInstance } from 'fastify'
import { createShoppingChat } from './shopping-agent.ts'

/** Select only the shopping chat runtime; finance, appointments and payment handlers stay scoped. */
export function createShoppingRuntime(app: FastifyInstance, env: NodeJS.ProcessEnv = process.env) {
  return createShoppingChat(app, { modelEnvironment: env })
}
