import { fileURLToPath } from 'node:url'
import staticFiles from '@fastify/static'
import Fastify from 'fastify'
import { createShoppingRuntime } from './modules/agent/subagents/shopping/shopping-runtime.ts'
import { decideHome } from './modules/agent/routing/home-decision.mjs'
import { registerHomeChat } from './modules/agent/home-chat.mjs'
import { createFinanceTurnDecision } from './modules/agent/subagents/finance/turn-decision.mjs'
import { registerPersonalProfile } from './modules/appointments/profile.mjs'
import { registerLearnedPreferences } from './modules/appointments/learned-preferences.mjs'
import { registerAppointments } from './modules/appointments/routes.mjs'
import { registerShopping } from './modules/shopping/routes.mjs'
import { registerNotifications } from './modules/notifications/routes.mjs'
import { registerPayments } from './modules/payments/routes.mjs'
import { registerWallet } from './modules/wallet/routes.mjs'
import { registerFinanceMonitoring } from './modules/wallet/monitor.mjs'
import { registerFinanceStudio } from './modules/wallet/studio.mjs'
import { registerWorkshop } from './modules/workshop/routes.mjs'
import { readRepaymentAgentContext, registerRepayments } from './modules/repayments/routes.mjs'
import { registerRepaymentAgent } from './modules/agent/subagents/finance/repayment.mjs'
import { registerOps } from './modules/ops/routes.ts'
import {
  emitLifeSignal,
  evaluateAttentionGate,
  purgeMemoryDerivedData,
  registerProactiveModule,
  type EmitLifeSignalInput,
} from './modules/proactive/index.ts'
import { registerDemoModule } from './modules/demo/routes.ts'
import { isDemoMode } from './platform/demo-mode.ts'
import { createGuests } from './platform/guest.mjs'
import { createAuth, type AuthOptions } from './platform/auth/routes.ts'
import { registerAdaptiveReview } from './modules/agent/adaptive/review-queue.ts'
import { registerFinanceAdaptiveReview } from './modules/agent/adaptive/finance-review-queue.ts'
import { registerTaskMemoryReview } from './modules/agent/adaptive/task-memory-queue.ts'
import { createAdaptiveRepository } from './modules/agent/memory/adaptive-repository.ts'
import { registerGoogleRevocationWorker } from './platform/auth/google-revocation.ts'
import type { LanguageModel } from 'ai'
import type { Pool, PoolClient } from 'pg'
import type { createReviewLifecycle } from './modules/agent/adaptive/background-review.ts'

type BuildAppOptions = {
  homeDecision?: (
    input: Parameters<typeof decideHome>[0],
    signal: AbortSignal,
  ) => string | undefined | Promise<string | undefined>
  financeHistoryDecision?: (state: unknown, signal: AbortSignal) => Promise<unknown>
  pool?: unknown
  payments?: Record<string, unknown>
  workshop?: Record<string, unknown>
  adaptive?: ReturnType<typeof createReviewLifecycle>
  adaptiveModel?: LanguageModel
  taskMemoryModel?: LanguageModel
  compactionModel?: LanguageModel
  auth?: AuthOptions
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
    onMemoryDisabled: async (ownerId: string) => {
      const db = (pool ?? notifications?.pool) as Pool | undefined
      if (!db) throw new Error('Database unavailable for memory purge')
      await purgeMemoryDerivedData(db, ownerId)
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
  const pool = options.pool ?? notifications?.pool
  const emitSignalTx = async (client: PoolClient, input: EmitLifeSignalInput) => {
    await client.query('SAVEPOINT papa_life_signal')
    try {
      await emitLifeSignal(client, input, { boss: notifications?.boss ?? undefined })
      await client.query('RELEASE SAVEPOINT papa_life_signal')
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT papa_life_signal')
      app.log.warn(
        { errorName: error instanceof Error ? error.name : 'Error', signalType: input.signalType },
        'Proactive life signal skipped',
      )
    }
  }
  const emitSignalPool = async (input: EmitLifeSignalInput) => {
    const db = (notifications?.pool ?? pool) as Pool | undefined
    if (!db) return
    try {
      await emitLifeSignal(db, input, { boss: notifications?.boss ?? undefined })
    } catch (error) {
      app.log.warn(
        { errorName: error instanceof Error ? error.name : 'Error', signalType: input.signalType },
        'Proactive life signal skipped',
      )
    }
  }
  if (notifications) registerGoogleRevocationWorker(app, notifications.pool, notifications.boss)
  registerOps(app, guest, notifications)
  registerProactiveModule(app, {
    pool: (notifications?.pool ?? pool ?? null) as Pool | null,
    boss: notifications?.boss ?? null,
    resolveOwnerId: guest,
    workerEnabled: process.env.PAPA_WORKER !== '0',
  })
  registerDemoModule(app, {
    pool: (notifications?.pool ?? pool ?? null) as Pool | null,
    enabled: demoMode,
    resolveOwnerId: guest,
    createSessionForAccount: auth.enabled ? auth.createSessionForAccount : undefined,
  })
  const workshopRef: { current?: ReturnType<typeof registerWorkshop> } = {}
  const appointmentServices = notifications
    ? {
        ...notifications,
        onCalendarChanged: async (recipient: string) => {
          workshopRef.current?.scheduleProactiveForSession(recipient)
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
  const appointments = registerAppointments(app, guest, appointmentServices, auth.enabled)
  const adaptiveEnabled = auth.enabled
    ? process.env.PAPA_ADAPTIVE !== '0'
    : process.env.PAPA_ADAPTIVE_TEST === '1' && process.env.NODE_ENV !== 'production'
  const adaptive =
    notifications && adaptiveEnabled && (process.env.PAPA_AI === '1' || options.adaptiveModel)
      ? registerAdaptiveReview(
          app,
          notifications.pool,
          notifications.boss,
          options.adaptiveModel,
          auth.enabled,
        )
      : undefined
  const taskMemory =
    process.env.PAPA_AI === '1' || options.taskMemoryModel || options.adaptiveModel
      ? registerTaskMemoryReview(
          app,
          notifications?.pool ?? (pool as never) ?? null,
          notifications?.boss,
          options.taskMemoryModel ?? options.adaptiveModel,
          {
            requireAccount: auth.enabled,
            onSaved: (ownerId, fields) => {
              if (
                fields.some(
                  (field) =>
                    field === 'workshop.interests' ||
                    field === 'workshop.budget' ||
                    field === 'workshop.schedule',
                )
              ) {
                workshopRef.current?.scheduleProactiveForSession(ownerId)
              }
              void emitSignalPool({
                ownerId,
                domain: 'memory',
                signalType: 'memory.preference_updated',
                entityId: ownerId,
                payload: { fields },
                dedupeKey: `memory.preference_updated:${ownerId}:${fields.join(',')}:${Date.now()}`,
              })
            },
          },
        )
      : undefined
  const sharedRepo =
    taskMemory?.repository ??
    adaptive?.repository ??
    createAdaptiveRepository((pool as never) ?? null, auth.enabled)
  registerPersonalProfile(app, guest, pool, undefined, { includeLearnedRoute: false })
  registerLearnedPreferences(
    app,
    guest,
    pool,
    sharedRepo,
    auth.enabled ? adaptive?.repository.shoppingPreference : undefined,
  )
  const isDemoRecipient =
    demoMode && pool && auth.enabled
      ? async (recipient: string) => {
          const result = await (pool as Pool).query(
            `SELECT 1 FROM app_accounts WHERE id = $1 AND email = 'demo@papa.local'`,
            [recipient],
          )
          return Boolean(result.rowCount)
        }
      : undefined
  const shoppingServices = notifications
    ? {
        ...notifications,
        onStockSignal: async (
          client: PoolClient,
          event: {
            ownerId: string
            watchId: string
            step: number
            branch: string
            source: string
            estimatedTotal: number | null
          },
        ) => {
          await emitSignalTx(client, {
            ownerId: event.ownerId,
            domain: 'shopping',
            signalType: 'shopping.restocked',
            entityId: event.watchId,
            severity: 'attention',
            payload: {
              branch: event.branch,
              source: event.source,
              estimatedTotal: event.estimatedTotal,
            },
            dedupeKey: `shopping.restocked:${event.watchId}:${event.step}`,
          })
        },
      }
    : undefined
  const { shoppingHistory, readShoppingCart } = registerShopping(
    app,
    guest,
    undefined,
    shoppingServices,
    {
      chat: process.env.PAPA_AI === '1' ? createShoppingRuntime(app) : undefined,
      adaptive: adaptive?.repository ?? {
        shoppingContext: (owner) => sharedRepo.shoppingContext(owner),
        shoppingPreferences: (owner) => sharedRepo.shoppingPreferences(owner),
      },
      isDemoRecipient,
      onCartChanged: async (
        client: PoolClient,
        ownerId: string,
        view: { revision?: number; plan?: { items?: unknown[] } | null },
      ) => {
        await emitSignalTx(client, {
          ownerId,
          domain: 'shopping',
          signalType: 'shopping.cart_updated',
          entityId: ownerId,
          payload: { revision: view?.revision ?? null, itemCount: view?.plan?.items?.length ?? 0 },
          dedupeKey: `shopping.cart_updated:${ownerId}:${view?.revision ?? Date.now()}`,
        })
      },
    },
    demoMode,
  )
  registerHomeChat(app, guest, pool, appointments, {
    shoppingHistory,
    readShoppingCart,
    financeDecision: process.env.PAPA_AI === '1' ? createFinanceTurnDecision() : undefined,
    adaptive: options.adaptive ?? adaptive?.lifecycle,
    taskMemory,
    requireMemoryConsent: auth.enabled,
    compactionModel: options.compactionModel,
    boss: notifications?.boss,
    homeDecision:
      options.homeDecision ??
      ((input: Parameters<typeof decideHome>[0], signal: AbortSignal) => {
        const enabled =
          (process.env.PAPA_HOME_DECISION ??
            (process.env.PAPA_AI_PROVIDER === 'google' ? '1' : '0')) === '1'
        return process.env.PAPA_AI === '1' && enabled ? decideHome(input, signal) : undefined
      }),
  })
  const financeAdaptive =
    adaptive && notifications
      ? registerFinanceAdaptiveReview(
          app,
          notifications.pool,
          notifications.boss,
          options.adaptiveModel,
          auth.enabled,
        )
      : undefined
  const onWalletTransaction = registerRepayments(app, guest, notifications, {
    historyDecision: options.financeHistoryDecision,
    onConfirmedDecision: financeAdaptive,
    onSettled: async (
      client: PoolClient,
      ownerId: string,
      updated: { id: string; revision: number },
    ) => {
      await emitSignalTx(client, {
        ownerId,
        domain: 'finance',
        signalType: 'repayment.cleared',
        entityId: updated.id,
        severity: 'attention',
        payload: { caseId: updated.id, revision: updated.revision },
        dedupeKey: `repayment.cleared:${updated.id}:${updated.revision}`,
      })
    },
  })
  const financeMonitoring = registerFinanceMonitoring(app, guest, {
    ...notifications,
    onMonitoringChange: async (client: import('pg').PoolClient, owner: string) =>
      onWalletTransaction?.onLedgerChange?.(client, owner),
  })
  const onFinanceLedgerChange = async (client: import('pg').PoolClient, owner: string) => {
    await onWalletTransaction?.onLedgerChange?.(client, owner)
    await financeMonitoring.onWalletChange(client, owner)
    await emitSignalTx(client, {
      ownerId: owner,
      domain: 'finance',
      signalType: 'wallet.updated',
      entityId: owner,
      dedupeKey: `wallet.updated:${owner}:${Date.now()}`,
    })
  }
  registerWallet(app, guest, pool, onWalletTransaction, onFinanceLedgerChange)
  registerFinanceStudio(app, guest, pool, onFinanceLedgerChange, financeMonitoring.configure)
  if (notifications) {
    registerRepaymentAgent(app, guest, {
      readContext: (sessionId: string, caseId: string, transactionId?: string) =>
        readRepaymentAgentContext(notifications.pool, sessionId, caseId, transactionId),
    })
  }
  const payments = registerPayments(app, guest, pool, {
    onWalletChange: financeMonitoring.onWalletChange,
    ...options.payments,
  })
  const workshop = registerWorkshop(app, guest, pool, notifications, {
    ...options.workshop,
    requireAccount: auth.enabled,
    onSignalTx: async (
      client: PoolClient,
      event: {
        ownerId: string
        signalType: string
        entityId?: string
        payload?: Record<string, unknown>
        dedupeKey: string
      },
    ) => {
      await emitSignalTx(client, {
        ownerId: event.ownerId,
        domain: 'workshop',
        signalType: event.signalType,
        entityId: event.entityId,
        payload: event.payload,
        dedupeKey: event.dedupeKey,
      })
    },
  })
  workshopRef.current = workshop
  payments.setOnPaymentPaid(
    async (event: {
      sessionId: string
      caseKind: string
      caseId: string
      paymentId: string
      paidAt: string
      applied?: boolean
    }) => {
      if (event.caseKind === 'workshop' && event.applied !== false) {
        await workshop.service.confirmPaymentForRegistration({
          sessionId: event.sessionId,
          registrationId: event.caseId,
          paymentId: event.paymentId,
          paidAt: event.paidAt,
        })
      }
    },
  )

  app.get('/api/health', async () => ({ status: 'ok' }))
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
