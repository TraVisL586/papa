import { buildApp } from './app.js'
import { readPort } from './config/env.js'

const app = buildApp()

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close())
}

try {
  await app.listen({ host: process.env.HOST || '0.0.0.0', port: readPort() })
} catch (error) {
  app.log.error(error)
  await app.close()
  process.exitCode = 1
}
