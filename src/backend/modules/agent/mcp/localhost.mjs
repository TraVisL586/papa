import { randomUUID } from 'node:crypto'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import Fastify from 'fastify'

export async function startLocalMcp(createServer) {
  const host = Fastify()
  const path = '/' + randomUUID()
  host.post(path, async (request, reply) => {
    const server = createServer(request)
    if (!server) return reply.code(403).send()
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    reply.hijack()
    reply.raw.once('close', () => void server.close())
    try {
      await server.connect(transport)
      await transport.handleRequest(request.raw, reply.raw, request.body)
    } catch {
      if (!reply.raw.headersSent) reply.raw.writeHead(502)
      reply.raw.end()
    }
  })
  host.delete(path, (_request, reply) => reply.code(204).send())
  const address = await host.listen({ host: '127.0.0.1', port: 0 })
  return { host, url: address + path }
}

const appRuntimes = new WeakMap()

export function localMcpTurns(app) {
  if (appRuntimes.has(app)) return appRuntimes.get(app)
  const scopes = new Map()
  let localMcp

  app.addHook('onClose', async () => {
    const active = await localMcp?.catch(() => null)
    await active?.host.close()
  })

  const run = async (createServer, generate) => {
    const scope = randomUUID()
    scopes.set(scope, createServer)
    try {
      localMcp ??= startLocalMcp((request) => scopes.get(request.headers['x-papa-turn'])?.()).catch(
        (error) => {
          localMcp = undefined
          throw error
        },
      )
      const { url } = await localMcp
      return await generate({ url, scope })
    } finally {
      scopes.delete(scope)
    }
  }
  appRuntimes.set(app, run)
  return run
}
