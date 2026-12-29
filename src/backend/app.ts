import { fileURLToPath } from 'node:url'
import staticFiles from '@fastify/static'
import Fastify from 'fastify'
import type { LanguageModel } from 'ai'
import type { Pool } from 'pg'
import { registerAppointments } from './modules/appointments/routes.mjs'
import { registerPersonalProfile } from './modules/appointments/profile.mjs'
import { registerLearnedPreferences } from './modules/appointments/learned-preferences.mjs'
import { registerUnifiedHomeChat } from './modules/agent/home-chat.ts'
import { createAdaptiveRepository } from './modules/agent/memory/adaptive-repository.ts'
import { registerByokModule } from './modules/byok/routes.ts'
import { registerDemoModule } from './modules/demo/routes.ts'
import { registerExpensesModule } from './modules/expenses/routes.ts'
import { registerMcpHubModule } from './modules/mcp-hub/routes.ts'
import { registerNotifications } from './modules/notifications/routes.mjs'
import { registerOps } from './modules/ops/routes.ts'
import {
  emitLifeSignal,
  evaluateAttentionGate,
  purgeMemoryDerivedData,
  registerGoalsModule,
  registerProactiveModule,
  registerWatchersModule,
  type EmitLifeSignalInput,
} from './modules/proactive/index.ts'
import { registerStudyModule } from './modules/study/routes.ts'
import { isDemoMode } from './platform/demo-mode.ts'
import { createGuests } from './platform/guest.mjs'
import { registerGoogleRevocationWorker } from './platform/auth/google-revocation.ts'
import { createAuth, type AuthOptions } from './platform/auth/routes.ts'

type BuildAppOptions = {
  pool?: unknown
  auth?: AuthOptions
  adaptiveModel?: LanguageModel
}

export function buildApp(options: BuildAppOptions = {}) {
  const app = Fastify({
    trustProxy: process.env.PAPA_TRUST_PROXY === '1' ? (_address, hop) => hop === 0 : false,
    logger: {
      serializers: {
        req(request) {
          return {
            method: request.method,
            route: request.routeOptions?.url ?? request.url.split('?')[0],
          }
        },
      },
    },
  })

  const frontend = fileURLToPath(new URL('../frontend/', import.meta.url))
  const demoMode = isDemoMode()

  const auth = createAuth({
    ...options.auth,
    demoMode,
    onMemoryDisabled: async (ownerId: string, client) => {
      await purgeMemoryDerivedData(client, ownerId)
    },
  })

  const guest = auth.enabled ? auth.owner : createGuests()

  app.addHook('onRequest', async (request, reply) => {
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
      request.headers['sec-fetch-site'] === 'cross-site'
    ) {
      return reply.code(403).send()
    }
  })

  auth.register(app, () => pool as Pool | undefined)

  const notifications = registerNotifications(app, guest, auth.session, {
    attentionGate: evaluateAttentionGate,
  })
  const pool = (options.pool ?? notifications?.pool ?? null) as Pool | null
  const boss = notifications?.boss ?? null
  const workerEnabled = process.env.PAPA_WORKER !== '0'

  const emitSignalPool = async (input: EmitLifeSignalInput) => {
    if (!pool) return
    try {
      await emitLifeSignal(pool, input, { boss: boss ?? undefined })
    } catch (error) {
      app.log.warn(
        { errorName: error instanceof Error ? error.name : 'Error', signalType: input.signalType },
        'Proactive life signal skipped',
      )
    }
  }

  if (notifications) registerGoogleRevocationWorker(app, notifications.pool, notifications.boss)

  registerOps(app, guest, notifications)
  registerByokModule(app, { pool, resolveOwnerId: guest })
  registerMcpHubModule(app, { pool, resolveOwnerId: guest })
  registerStudyModule(app, { pool, boss, resolveOwnerId: guest, workerEnabled })
  registerExpensesModule(app, { pool, boss, resolveOwnerId: guest })
  registerWatchersModule(app, { pool, boss, resolveOwnerId: guest, workerEnabled })
  registerGoalsModule(app, { pool, boss, resolveOwnerId: guest, workerEnabled })

  registerProactiveModule(app, {
    pool,
    boss,
    resolveOwnerId: guest,
    workerEnabled,
  })

  registerDemoModule(app, {
    pool,
    enabled: demoMode,
    resolveOwnerId: guest,
    createSessionForAccount: auth.enabled ? auth.createSessionForAccount : undefined,
  })

  const appointmentServices = notifications
    ? {
        ...notifications,
        onCalendarChanged: async (recipient: string) => {
          await emitSignalPool({
            ownerId: recipient,
            domain: 'personal',
            signalType: 'calendar.updated',
            entityId: recipient,
            dedupeKey: `calendar.updated:${recipient}:${Date.now()}`,
          })
        },
      }
    : undefined

  registerAppointments(app, guest, appointmentServices, auth.enabled)

  const sharedRepo = createAdaptiveRepository(pool as never, auth.enabled)
  registerPersonalProfile(app, guest, pool, undefined, { includeLearnedRoute: false })
  registerLearnedPreferences(app, guest, pool, sharedRepo, undefined)

  registerUnifiedHomeChat(app, guest, pool, { boss, requireAccount: auth.enabled })

  app.get('/api/health', async () => ({ status: 'ok', version: '3.0.0' }))
  app.get('/favicon.ico', async (_request, reply) => {
    reply.header('Cache-Control', 'public, max-age=86400')
    return reply.type('image/x-icon').sendFile('favicon.ico')
  })

  app.register(staticFiles, {
    root: frontend,
    cacheControl: false,
    setHeaders(res, filePath) {
      if (/[/\\]assets[/\\]/.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      } else if (/[/\\](?:index\.html|sw\.js)$/.test(filePath)) {
        res.setHeader('Cache-Control', 'no-cache')
      }
    },
  })

  app.setNotFoundHandler((request, reply) => {
    const pathname = request.url.split('?')[0]
    const isNavigation = request.method === 'GET' && request.headers.accept?.includes('text/html')
    const isApiOrAsset = /^\/(api|assets)(\/|$)/.test(pathname) || pathname.includes('.')
    if (isNavigation && !isApiOrAsset) return reply.sendFile('index.html')
    return reply.code(404).send({ message: 'Not found' })
  })

  return app
}
