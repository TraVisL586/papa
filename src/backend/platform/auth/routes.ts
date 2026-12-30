import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import {
  exchangeLoginLink,
  issueLoginLink,
  resendLoginLink,
  type SendLoginLink,
} from './email-link.ts'
import {
  loginWithPassword,
  registerPasswordAccount,
  setAccountPassword,
  strongPassword,
} from './password.ts'
import {
  accountPolicyVersion,
  completeAccountPolicy,
  deleteAccount,
  deletionStatus,
  exportAccount,
  setMemory,
} from './privacy.ts'
import { transaction } from '../transaction.mjs'
import {
  completeGoogleOAuth,
  consumeGoogleOAuthState,
  createGoogleOidc,
  GoogleOidcError,
  issueGoogleOAuthState,
  type GoogleOidcClient,
  type GoogleOidcConfig,
} from './google-oidc.ts'
import {
  createAccountSession,
  digest,
  lockRecentSession,
  newToken,
  oauthBindingCookies,
  readAccountSession,
  rotateAccountSessions,
  sessionCookies,
  type AccountSession,
} from './session.ts'

export type AuthOptions = {
  enabled?: boolean
  origin?: string
  demoMode?: boolean
  onMemoryDisabled?: (ownerId: string, client: PoolClient) => Promise<void>
  sendLink?: SendLoginLink
  google?: GoogleOidcConfig & { request?: typeof fetch }
}

const publicApi = new Set([
  '/api/auth/session',
  '/api/auth/register',
  '/api/auth/login',
  '/api/auth/link',
  '/api/auth/verify',
  '/api/auth/logout',
  '/api/auth/google/start',
  '/api/auth/google/callback',
  '/api/auth/deletion/status',
  '/api/health',
  '/api/appointments/calendar/changes',
  '/api/demo/status',
  '/api/demo/login',
])
const providerCallbacks = new Set(['/api/appointments/calendar/changes'])
const policyExempt = new Set(['/api/auth/policy', '/api/auth/data/export', '/api/auth/data/delete'])
const calendarCallbackPath = '/api/appointments/calendar/callback'
const registerInput = z
  .object({
    username: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .regex(/^[A-Za-z0-9._@-]+$/),
    password: z.string().max(128).refine(strongPassword),
    returnTo: z.string().max(2048).optional(),
  })
  .strict()
const loginInput = z
  .object({
    username: z
      .string()
      .trim()
      .min(3)
      .max(254)
      .regex(/^[A-Za-z0-9._@-]+$/),
    password: z.string().min(4).max(128),
    returnTo: z.string().max(2048).optional(),
  })
  .strict()
const setPasswordInput = z
  .object({
    password: z.string().max(128).refine(strongPassword),
  })
  .strict()
const policyInput = z
  .object({ version: z.string(), terms: z.literal(true), privacy: z.literal(true) })
  .strict()
const memoryInput = z.object({ enabled: z.boolean() }).strict()
const sessionInput = z.object({ id: z.string().uuid() }).strict()
const emailInput = z
  .object({ email: z.string().trim().email().max(254), returnTo: z.string().max(2048).optional() })
  .strict()
const tokenInput = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict()
const googleStartInput = z
  .object({ returnTo: z.string().max(2048).optional() })
  .strict()
  .optional()
const googleCallbackQuery = z.object({
  state: z.string().max(256).optional(),
  code: z.string().min(1).max(4096).optional(),
  error: z.string().max(128).optional(),
})

function appOrigin(value?: string) {
  if (!value) return
  try {
    const url = new URL(value)
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (
      (url.protocol === 'https:' || (url.protocol === 'http:' && local)) &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
    )
      return url.origin
  } catch {
    return
  }
}

function localReturn(value: string | undefined, origin: string) {
  if (!value?.startsWith('/') || value.startsWith('//') || /[\\\s]/.test(value)) return '/'
  const parsed = new URL(value, origin)
  if (
    parsed.origin !== origin ||
    parsed.pathname.startsWith('/api/') ||
    parsed.pathname === '/dang-nhap'
  )
    return '/'
  return parsed.pathname + parsed.search + parsed.hash
}

export function createAuth(options: AuthOptions = {}) {
  const enabled =
    options.enabled ?? (process.env.PAPA_AUTH === '1' || process.env.NODE_ENV === 'production')
  const origin = appOrigin(options.origin ?? process.env.PAPA_PUBLIC_ORIGIN)
  const secure = origin?.startsWith('https:') ?? process.env.NODE_ENV === 'production'
  const cookies = sessionCookies(secure)
  const oauthCookies = oauthBindingCookies(secure)
  const sessions = new WeakMap<FastifyRequest, AccountSession>()
  let activeGetPool: () => Pool | undefined = () => undefined

  return {
    enabled,
    session: (request: FastifyRequest) => sessions.get(request),
    cookies,
    async createSessionForAccount(
      accountId: string,
      reply: FastifyReply,
      request?: FastifyRequest,
    ) {
      const pool = activeGetPool()
      if (!pool) throw new Error('Account pool unavailable')
      const oldSession = request ? cookies.token(request) : undefined
      const token = newToken()
      await transaction(pool, async (client: PoolClient) => {
        if (oldSession) {
          await client.query('DELETE FROM app_sessions WHERE token_hash = $1', [digest(oldSession)])
        }
        await createAccountSession(client, accountId, token)
      })
      if (request && oauthCookies.token(request)) oauthCookies.set(reply)
      cookies.set(reply, token)
    },
    owner(request: FastifyRequest) {
      const session = sessions.get(request)
      if (!session) throw new Error('Account required for this route')
      return session.account.id
    },
    register(app: FastifyInstance, getPool: () => Pool | undefined) {
      activeGetPool = getPool
      const sendLink =
        options.sendLink ??
        resendLoginLink((status) => {
          app.log.warn({ status }, 'Resend login email request rejected')
        })
      const googleOidc: GoogleOidcClient | null = createGoogleOidc(
        {
          clientId:
            options.google?.clientId ??
            process.env.GOOGLE_AUTH_CLIENT_ID ??
            process.env.GOOGLE_CALENDAR_CLIENT_ID,
          clientSecret:
            options.google?.clientSecret ??
            process.env.GOOGLE_AUTH_CLIENT_SECRET ??
            process.env.GOOGLE_CALENDAR_CLIENT_SECRET,
          redirectUri:
            options.google?.redirectUri ??
            process.env.GOOGLE_AUTH_REDIRECT_URI ??
            process.env.GOOGLE_CALENDAR_REDIRECT_URI ??
            (origin ? origin + '/api/auth/google/callback' : undefined),
          tokenKey: options.google?.tokenKey ?? process.env.GOOGLE_CALENDAR_TOKEN_KEY,
        },
        options.google?.request,
        (fields) => {
          app.log.warn(fields, 'Google auth disabled or partially configured')
        },
      )

      async function identify(request: FastifyRequest) {
        const pool = getPool()
        const token = cookies.token(request)
        const session =
          enabled && pool && token
            ? await readAccountSession(pool, token, accountPolicyVersion)
            : null
        if (session) sessions.set(request, session)
        return session
      }

      async function processGoogleCallback(
        request: FastifyRequest,
        reply: import('fastify').FastifyReply,
      ) {
        const pool = getPool()
        reply.header('Referrer-Policy', 'no-referrer')
        reply.header('Cache-Control', 'no-store')
        const binding = oauthCookies.token(request)
        oauthCookies.set(reply)

        const redirectFailure = (
          reason: string,
          mode: 'login' | 'link' = 'login',
          returnPath?: string,
        ) => {
          const target =
            mode === 'link' && returnPath ? returnPath : mode === 'link' ? '/ca-nhan' : '/dang-nhap'
          return reply.redirect(`${target}?auth_error=${encodeURIComponent(reason)}`)
        }
        if (!enabled || !pool || !origin || !googleOidc) return redirectFailure('failed')

        const parsed = googleCallbackQuery.safeParse(request.query)
        if (!parsed.success || !parsed.data.state) return redirectFailure('invalid')
        const pending = await consumeGoogleOAuthState(pool, parsed.data.state, binding)
        if (!pending) return redirectFailure('invalid')
        const pendingReturnPath =
          pending.mode === 'link'
            ? localReturn(pending.returnTo, origin).split(/[?#]/, 1)[0]
            : undefined
        if (parsed.data.error)
          return redirectFailure(
            parsed.data.error === 'access_denied' ? 'denied' : 'failed',
            pending.mode,
            pendingReturnPath,
          )
        if (!parsed.data.code) return redirectFailure('invalid', pending.mode, pendingReturnPath)

        const currentSession = await identify(request)
        if (
          pending.mode === 'link' &&
          (!currentSession?.recent ||
            currentSession.id !== pending.sessionId ||
            currentSession.account.id !== pending.accountId)
        ) {
          return redirectFailure('invalid', 'link', pendingReturnPath)
        }

        let identity
        const {
          rows: [exchange],
        } = await pool.query<{ started_at: string }>('SELECT clock_timestamp()::text AS started_at')
        try {
          identity = await googleOidc.exchangeAndVerify(
            parsed.data.code,
            pending.verifier,
            pending.nonceHash,
          )
        } catch (error) {
          const reason = error instanceof GoogleOidcError ? error.reason : 'failed'
          app.log.warn({ reason }, 'Google OAuth callback verification failed')
          return redirectFailure(reason, pending.mode, pendingReturnPath)
        }

        const result = await completeGoogleOAuth(pool, {
          ...identity,
          mode: pending.mode,
          linkAccountId: pending.accountId,
          linkSessionId: pending.sessionId,
          exchangeStartedAt: exchange.started_at,
          tokenKey: googleOidc.tokenKey,
          oldSession: cookies.token(request),
        })
        if (!result.ok) return redirectFailure(result.reason, pending.mode, pendingReturnPath)
        cookies.set(reply, result.sessionToken)
        return reply.redirect(localReturn(pending.returnTo, origin))
      }

      app.addHook('onRequest', async (request, reply) => {
        const path = request.url.split('?', 1)[0]
        if (!enabled || !path.startsWith('/api/')) return
        const safeMethod = ['GET', 'HEAD', 'OPTIONS'].includes(request.method)
        const sameOrigin = request.headers.origin
          ? Boolean(origin && request.headers.origin === origin)
          : request.headers['sec-fetch-site'] === 'same-origin'
        if (!providerCallbacks.has(path) && !safeMethod && !sameOrigin) {
          return reply.code(403).send({ code: 'origin-not-allowed' })
        }
        if (path.startsWith('/api/auth/')) {
          reply.header('Cache-Control', 'no-store')
        }
        if (path === calendarCallbackPath && request.method === 'GET') {
          const rejectToLogin = () => {
            reply.header('Cache-Control', 'no-store')
            reply.header('Referrer-Policy', 'no-referrer')
            return reply.redirect('/dang-nhap?auth_error=invalid')
          }
          if (oauthCookies.token(request)) {
            const pool = getPool()
            const parsed = googleCallbackQuery.safeParse(request.query)
            const hasOAuthState = Boolean(
              pool &&
              parsed.success &&
              parsed.data.state &&
              (
                await pool.query(
                  'SELECT 1 FROM app_oauth_states WHERE state_hash = $1 AND expires_at > now()',
                  [digest(parsed.data.state)],
                )
              ).rowCount,
            )
            if (hasOAuthState) {
              return processGoogleCallback(request, reply)
            }
            oauthCookies.set(reply)
            if (!(await identify(request))) return rejectToLogin()
          } else if (
            request.headers.accept?.toLowerCase().includes('text/html') &&
            !(await identify(request))
          ) {
            // Top-level browser OAuth redirects without a binding cookie recover on login instead of dead-ending on raw 401 JSON.
            return rejectToLogin()
          }
        }
        if (publicApi.has(path)) return
        reply.header('Cache-Control', 'no-store')
        if (!getPool()) return reply.code(503).send({ code: 'auth-unavailable' })
        const session = await identify(request)
        if (!session) return reply.code(401).send({ code: 'login-required' })
        if (!session.policyComplete && !policyExempt.has(path))
          return reply.code(403).send({ code: 'account-policy-required' })
      })

      app.get('/api/auth/session', async (request, reply) => {
        reply.header('Cache-Control', 'no-store')
        const session = await identify(request)
        const ready = Boolean(getPool() && origin)
        const passwordAvailable = Boolean(enabled && ready)
        const emailLinkAvailable = Boolean(enabled && ready && sendLink)
        const googleAvailable = Boolean(enabled && ready && googleOidc)
        return {
          required: enabled,
          account: session ? { ...session.account, googleLinked: session.googleLinked } : null,
          available: !enabled || passwordAvailable || emailLinkAvailable || googleAvailable,
          passwordAvailable,
          emailLinkAvailable,
          googleAvailable,
          ...(options.demoMode ? { demoMode: true } : {}),
          ...(session && {
            policyComplete: session.policyComplete,
            policyVersion: accountPolicyVersion,
            recentAuthentication: session.recent,
            recentAuthenticationUntil: session.recentUntil,
            aiMemoryEnabled: session.memoryEnabled,
          }),
        }
      })

      app.post('/api/auth/register', async (request, reply) => {
        const pool = getPool()
        if (!enabled || !pool || !origin) return reply.code(503).send({ code: 'auth-unavailable' })
        const input = registerInput.safeParse(request.body)
        if (!input.success) return reply.code(400).send({ code: 'invalid-registration' })
        const created = await registerPasswordAccount(pool, {
          username: input.data.username,
          password: input.data.password,
          ip: request.ip,
          oldSession: cookies.token(request),
        })
        if (!created.ok) {
          if (created.reason === 'rate-limited') {
            reply.header('Retry-After', String(created.retryAfterSeconds))
            return reply.code(429).send({ code: 'rate-limited' })
          }
          return reply.code(409).send({ code: created.reason })
        }
        if (oauthCookies.token(request)) oauthCookies.set(reply)
        cookies.set(reply, created.token)
        return reply
          .code(201)
          .send({ account: created.account, returnTo: localReturn(input.data.returnTo, origin) })
      })

      app.post('/api/auth/login', async (request, reply) => {
        const pool = getPool()
        if (!enabled || !pool || !origin) return reply.code(503).send({ code: 'auth-unavailable' })
        const input = loginInput.safeParse(request.body)
        if (!input.success) return reply.code(400).send({ code: 'invalid-credentials' })
        const signedIn = await loginWithPassword(pool, {
          username: input.data.username,
          password: input.data.password,
          ip: request.ip,
          oldSession: cookies.token(request),
        })
        if (!signedIn.ok) {
          if (signedIn.reason === 'rate-limited') {
            reply.header('Retry-After', String(signedIn.retryAfterSeconds))
            return reply.code(429).send({ code: 'rate-limited' })
          }
          return reply.code(401).send({ code: signedIn.reason })
        }
        if (oauthCookies.token(request)) oauthCookies.set(reply)
        cookies.set(reply, signedIn.token)
        return { account: signedIn.account, returnTo: localReturn(input.data.returnTo, origin) }
      })

      app.route({
        method: ['POST', 'PATCH'],
        url: '/api/auth/password',
        async handler(request, reply) {
          const pool = getPool()
          const session = sessions.get(request) ?? (await identify(request))
          if (!enabled || !pool || !origin)
            return reply.code(503).send({ code: 'auth-unavailable' })
          if (!session) return reply.code(401).send({ code: 'login-required' })
          if (!session.recent) return reply.code(403).send({ code: 'reauth-required' })
          const input = setPasswordInput.safeParse(request.body)
          if (!input.success) return reply.code(400).send({ code: 'invalid-password' })
          const updated = await setAccountPassword(
            pool,
            session,
            input.data.password,
            request.method === 'PATCH',
          )
          if (!updated.token)
            return reply
              .code(updated.reason === 'login-required' ? 401 : 409)
              .send({ code: updated.reason })
          oauthCookies.set(reply)
          cookies.set(reply, updated.token)
          return { account: updated.account }
        },
      })

      app.post('/api/auth/link', async (request, reply) => {
        const pool = getPool()
        if (!enabled || !pool || !origin || !sendLink)
          return reply.code(503).send({ code: 'auth-unavailable' })
        const input = emailInput.safeParse(request.body)
        if (!input.success) return reply.code(400).send({ code: 'invalid-email' })
        const email = input.data.email.toLowerCase()
        const token = await issueLoginLink(
          pool,
          email,
          request.ip,
          localReturn(input.data.returnTo, origin),
        )
        if (token) {
          const url = new URL('/dang-nhap', origin)
          url.hash = new URLSearchParams({ token }).toString()
          try {
            await sendLink(email, url)
          } catch {
            app.log.warn('Login email delivery failed')
            return reply.code(503).send({ code: 'email-unavailable' })
          }
        }
        return reply.code(202).send({ accepted: true })
      })

      app.post('/api/auth/verify', async (request, reply) => {
        const pool = getPool()
        if (!enabled || !pool) return reply.code(503).send({ code: 'auth-unavailable' })
        const input = tokenInput.safeParse(request.body)
        const verified =
          input.success && (await exchangeLoginLink(pool, input.data.token, cookies.token(request)))
        if (!verified) return reply.code(400).send({ code: 'invalid-link' })
        if (oauthCookies.token(request)) oauthCookies.set(reply)
        cookies.set(reply, verified.token)
        return { account: verified.account, returnTo: verified.returnTo }
      })

      app.post('/api/auth/google/start', async (request, reply) => {
        const pool = getPool()
        if (!enabled || !pool || !origin || !googleOidc)
          return reply.code(503).send({ code: 'auth-unavailable' })
        const parsed = googleStartInput.safeParse(request.body)
        if (!parsed.success) return reply.code(400).send({ code: 'invalid-request' })
        const issued = await issueGoogleOAuthState(pool, {
          mode: 'login',
          returnTo: localReturn(parsed.data?.returnTo, origin),
        })
        oauthCookies.set(reply, issued.binding)
        return {
          url: googleOidc.authorizationUrl({
            state: issued.state,
            verifier: issued.verifier,
            nonce: issued.nonce,
          }),
        }
      })

      app.post('/api/auth/google/link', async (request, reply) => {
        const pool = getPool()
        const session = sessions.get(request) ?? (await identify(request))
        if (!enabled || !pool || !origin || !googleOidc || !session)
          return reply.code(503).send({ code: 'auth-unavailable' })
        if (!session.recent) return reply.code(403).send({ code: 'reauth-required' })
        const parsed = googleStartInput.safeParse(request.body)
        if (!parsed.success) return reply.code(400).send({ code: 'invalid-request' })
        const issued = await issueGoogleOAuthState(pool, {
          mode: 'link',
          accountId: session.account.id,
          sessionId: session.id,
          returnTo: localReturn(parsed.data?.returnTo, origin),
        })
        oauthCookies.set(reply, issued.binding)
        return {
          url: googleOidc.authorizationUrl({
            state: issued.state,
            verifier: issued.verifier,
            nonce: issued.nonce,
          }),
        }
      })

      app.get('/api/auth/google/callback', (request, reply) =>
        processGoogleCallback(request, reply),
      )

      app.post('/api/auth/policy', async (request, reply) => {
        const pool = getPool()
        const session = sessions.get(request)
        if (!pool || !session) return reply.code(401).send({ code: 'login-required' })
        const input = policyInput.safeParse(request.body)
        if (!input.success || input.data.version !== accountPolicyVersion)
          return reply.code(409).send({ code: 'policy-version-changed' })
        await completeAccountPolicy(pool, session.account.id)
        return reply.code(204).send()
      })

      app.get('/api/auth/settings', async (request, reply) => {
        const pool = getPool()
        const session = sessions.get(request)
        if (!pool || !session) return reply.code(401).send({ code: 'login-required' })
        const [devices, google] = await Promise.all([
          pool.query(
            `SELECT id, id=$2 AS current, authenticated_at AS "authenticatedAt", last_seen_at AS "lastSeenAt", expires_at AS "expiresAt"
            FROM app_sessions WHERE account_id=$1 AND expires_at>now() ORDER BY current DESC, last_seen_at DESC NULLS LAST`,
            [session.account.id, session.id],
          ),
          pool.query(
            `SELECT EXISTS(SELECT 1 FROM appointment_calendar_connections WHERE recipient=$1) AS "calendarConnected",
            (SELECT state FROM app_google_revocations WHERE recipient=$1) AS "calendarRevocation"`,
            [session.account.id],
          ),
        ])
        return { sessions: devices.rows, ...google.rows[0] }
      })

      app.post('/api/auth/sessions/revoke', async (request, reply) => {
        const pool = getPool()
        const session = sessions.get(request)
        if (!pool || !session) return reply.code(401).send({ code: 'login-required' })
        if (!session.recent) return reply.code(403).send({ code: 'reauth-required' })
        const input = sessionInput.safeParse(request.body)
        if (!input.success || input.data.id === session.id)
          return reply.code(400).send({ code: 'invalid-request' })
        const revoked = await transaction(pool, async (client: PoolClient) => {
          await client.query('SELECT id FROM app_accounts WHERE id=$1 FOR UPDATE', [
            session.account.id,
          ])
          if (!(await lockRecentSession(client, session))) return false
          await client.query('DELETE FROM app_sessions WHERE account_id=$1 AND id=$2', [
            session.account.id,
            input.data.id,
          ])
          return true
        })
        if (!revoked) return reply.code(403).send({ code: 'reauth-required' })
        return reply.code(204).send()
      })

      app.post('/api/auth/google/unlink', async (request, reply) => {
        const pool = getPool()
        const session = sessions.get(request)
        if (!pool || !session) return reply.code(401).send({ code: 'login-required' })
        if (!session.recent) return reply.code(403).send({ code: 'reauth-required' })
        const result = await transaction(pool, async (client: PoolClient) => {
          const {
            rows: [account],
          } = await client.query<{ has_password: boolean }>(
            'SELECT password_hash IS NOT NULL AS has_password FROM app_accounts WHERE id=$1 FOR UPDATE',
            [session.account.id],
          )
          if (!account?.has_password) return null
          const token = await rotateAccountSessions(client, session)
          if (!token) return null
          await client.query('DELETE FROM app_google_identities WHERE account_id=$1', [
            session.account.id,
          ])
          return token
        })
        if (!result) return reply.code(409).send({ code: 'password-required' })
        cookies.set(reply, result)
        oauthCookies.set(reply)
        return reply.code(204).send()
      })

      app.post('/api/auth/memory', async (request, reply) => {
        const pool = getPool()
        const session = sessions.get(request)
        if (!pool || !session) return reply.code(401).send({ code: 'login-required' })
        const input = memoryInput.safeParse(request.body)
        if (!input.success) return reply.code(400).send({ code: 'invalid-request' })
        await setMemory(
          pool,
          session.account.id,
          input.data.enabled,
          !input.data.enabled && options.onMemoryDisabled
            ? async (client, ownerId) => {
                await options.onMemoryDisabled!(ownerId, client)
              }
            : undefined,
        )
        return reply.code(204).send()
      })

      app.get('/api/auth/data/export', async (request, reply) => {
        const pool = getPool()
        const session = sessions.get(request)
        if (!pool || !session) return reply.code(401).send({ code: 'login-required' })
        if (!session.recent) return reply.code(403).send({ code: 'reauth-required' })
        const data = await exportAccount(pool, session)
        if (!data) return reply.code(403).send({ code: 'reauth-required' })
        reply.header('Content-Disposition', 'attachment; filename="papa-data.json"')
        return data
      })

      app.post('/api/auth/data/delete', async (request, reply) => {
        const pool = getPool()
        const session = sessions.get(request)
        if (!pool || !session) return reply.code(401).send({ code: 'login-required' })
        if (!session.recent) return reply.code(403).send({ code: 'reauth-required' })
        if (
          !z
            .object({ confirm: z.literal(true) })
            .strict()
            .safeParse(request.body).success
        )
          return reply.code(400).send({ code: 'invalid-request' })
        const receipt = await deleteAccount(pool, session)
        if (!receipt) return reply.code(403).send({ code: 'reauth-required' })
        cookies.set(reply)
        oauthCookies.set(reply)
        return reply.code(202).send({ receipt })
      })

      app.post('/api/auth/deletion/status', async (request, reply) => {
        const pool = getPool()
        const input = tokenInput.safeParse(request.body)
        const status = pool && input.success && (await deletionStatus(pool, input.data.token))
        return status || reply.code(404).send({ code: 'not-found' })
      })

      app.post('/api/auth/logout', async (request, reply) => {
        const pool = getPool()
        const token = cookies.token(request)
        if (enabled && pool && token)
          await pool.query('DELETE FROM app_sessions WHERE token_hash = $1', [digest(token)])
        cookies.set(reply)
        if (oauthCookies.token(request)) oauthCookies.set(reply)
        return reply.code(204).send()
      })
    },
  }
}
