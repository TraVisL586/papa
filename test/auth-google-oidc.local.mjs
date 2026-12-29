import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, randomUUID, sign as cryptoSign } from 'node:crypto'
import { test } from 'node:test'
import pg from 'pg'
import { runMigrations } from '../migrations/migrate.mjs'
import { buildApp } from '../dist/backend/app.js'
import { createGoogleOidc } from '../dist/backend/platform/auth/google-oidc.js'
import { accountPolicyVersion } from '../dist/backend/platform/auth/privacy.js'
import { processGoogleRevocations } from '../dist/backend/platform/auth/google-revocation.js'

const database = process.env.AUTH_OPS_TEST_DATABASE_URL
const origin = 'https://papa.example'
const googleRedirect = origin + '/api/auth/google/callback'
const calendarCallback = origin + '/api/appointments/calendar/callback'

async function acceptPolicy(app, cookie) {
  const result = await app.inject({
    method: 'POST',
    url: '/api/auth/policy',
    headers: { origin, cookie },
    payload: { version: accountPolicyVersion, terms: true, privacy: true },
  })
  assert.equal(result.statusCode, 204, result.body)
}

function signJwt(privateKey, kid, payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString(
    'base64url',
  )
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = cryptoSign(
    'RSA-SHA256',
    Buffer.from(`${header}.${body}`, 'ascii'),
    privateKey,
  ).toString('base64url')
  return `${header}.${body}.${signature}`
}

function mergeCookies(existing, setCookieHeader) {
  const jar = new Map(
    existing
      ? existing.split(/;\s*/).map((pair) => {
          const idx = pair.indexOf('=')
          return [pair.slice(0, idx), pair.slice(idx + 1)]
        })
      : [],
  )
  const headers = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : []
  for (const raw of headers) {
    const [kv, ...attrs] = raw.split(/;\s*/)
    const idx = kv.indexOf('=')
    const name = kv.slice(0, idx)
    const value = kv.slice(idx + 1)
    const maxAgeZero = attrs.some((attr) => attr.toLowerCase() === 'max-age=0')
    if (maxAgeZero || !value) jar.delete(name)
    else jar.set(name, value)
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

test('Google OIDC config validation checks redirect URI and token key', () => {
  const reports = []
  assert.equal(
    createGoogleOidc({}, fetch, (report) => reports.push(report)),
    null,
  )
  assert.deepEqual(reports, [])

  const bad = createGoogleOidc(
    {
      clientId: 'client-1',
      redirectUri: 'http://evil.example/api/auth/google/callback',
      tokenKey: 'bad',
    },
    fetch,
    (report) => reports.push(report),
  )
  assert.equal(bad, null)
  assert.deepEqual(reports, [
    {
      missing: ['GOOGLE_AUTH_CLIENT_SECRET'],
      invalid: ['GOOGLE_AUTH_REDIRECT_URI', 'GOOGLE_CALENDAR_TOKEN_KEY'],
    },
  ])
})

test(
  'Google OAuth signs in via verified OIDC, defends CSRF/replay, links accounts, and auto-connects Calendar',
  { skip: !database },
  async (t) => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const jwk = publicKey.export({ format: 'jwk' })
    const kid = 'test-google-key-1'
    const tokenKey = randomBytes(32).toString('base64url')
    const googleEmail = `${randomUUID()}@gmail.com`

    const previousEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      GOOGLE_CALENDAR_CLIENT_ID: process.env.GOOGLE_CALENDAR_CLIENT_ID,
      GOOGLE_CALENDAR_CLIENT_SECRET: process.env.GOOGLE_CALENDAR_CLIENT_SECRET,
      GOOGLE_CALENDAR_REDIRECT_URI: process.env.GOOGLE_CALENDAR_REDIRECT_URI,
      GOOGLE_CALENDAR_TOKEN_KEY: process.env.GOOGLE_CALENDAR_TOKEN_KEY,
      PAPA_AI: process.env.PAPA_AI,
      PAPA_DEMO_MODE: process.env.PAPA_DEMO_MODE,
    }
    process.env.DATABASE_URL = database
    process.env.GOOGLE_CALENDAR_CLIENT_ID = 'google-client-id'
    process.env.GOOGLE_CALENDAR_CLIENT_SECRET = 'google-client-secret'
    process.env.GOOGLE_CALENDAR_REDIRECT_URI = calendarCallback
    process.env.GOOGLE_CALENDAR_TOKEN_KEY = tokenKey
    process.env.PAPA_AI = '0'
    process.env.PAPA_DEMO_MODE = '1'
    t.after(() => {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    })

    const activeNonces = new Map()
    let nextTokenResponse = () => ({})
    const expectedCalendarRefresh = 'refresh-token-' + randomUUID()
    let calendarListCalls = 0

    t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === 'https://www.googleapis.com/oauth2/v3/certs') {
        return Response.json(
          { keys: [{ ...jwk, kid, use: 'sig', alg: 'RS256' }] },
          {
            headers: { 'cache-control': 'public, max-age=300' },
          },
        )
      }
      if (url === 'https://oauth2.googleapis.com/token') {
        const body = options.body
        const grant = body.get('grant_type')
        if (grant === 'refresh_token') {
          assert.equal(body.get('refresh_token'), expectedCalendarRefresh)
          return Response.json({
            access_token: 'cal-access-token',
            scope:
              'https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.events.owned',
          })
        }
        assert.equal(grant, 'authorization_code')
        assert.equal(body.get('redirect_uri'), googleRedirect)
        const code = body.get('code')
        const nonce = activeNonces.get(code) ?? 'wrong-nonce'
        return Response.json(nextTokenResponse(nonce))
      }
      if (url.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events')) {
        calendarListCalls++
        const start = new Date(Date.now() + 3_600_000).toISOString()
        const end = new Date(Date.now() + 7_200_000).toISOString()
        return Response.json({
          items: [
            {
              id: 'google-login-event-1',
              etag: '"etag-1"',
              status: 'confirmed',
              summary: 'Lịch tự động sau Google Login',
              location: 'Nhà Văn hóa Thanh Niên, Quận 1, TP.HCM',
              organizer: { self: true },
              start: { dateTime: start },
              end: { dateTime: end },
            },
          ],
        })
      }
      throw new Error('Unexpected fetch URL in Google OIDC test: ' + url)
    })

    await runMigrations({ connectionString: database, logger() {} })
    const pool = new pg.Pool({ connectionString: database })
    await pool.query('DELETE FROM app_auth_attempts')
    const app = buildApp({
      auth: {
        enabled: true,
        origin,
        google: {
          clientId: 'google-client-id',
          clientSecret: 'google-client-secret',
          redirectUri: googleRedirect,
          tokenKey,
        },
      },
    })
    t.after(async () => {
      await app.close()
      await pool.end()
    })

    const sessionMeta = await app.inject({ url: '/api/auth/session' })
    assert.equal(sessionMeta.statusCode, 200)
    assert.deepEqual(sessionMeta.json(), {
      required: true,
      account: null,
      available: true,
      passwordAvailable: true,
      emailLinkAvailable: false,
      googleAvailable: true,
      demoMode: true,
    })

    // Cross-origin start is blocked.
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/auth/google/start',
          headers: { origin: 'https://attacker.example' },
          payload: {},
        })
      ).statusCode,
      403,
    )

    async function beginGoogle(endpoint, cookie = '', returnTo = '/ca-nhan') {
      const res = await app.inject({
        method: 'POST',
        url: endpoint,
        headers: { origin, ...(cookie ? { cookie } : {}) },
        payload: { returnTo },
      })
      assert.equal(res.statusCode, 200, res.body)
      const authUrl = new URL(res.json().url)
      assert.equal(authUrl.origin, 'https://accounts.google.com')
      assert.ok(authUrl.searchParams.get('scope').includes('calendar.events.owned'))
      assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256')
      const state = authUrl.searchParams.get('state')
      const nonce = authUrl.searchParams.get('nonce')
      const nextCookie = mergeCookies(cookie, res.headers['set-cookie'])
      return { state, nonce, cookie: nextCookie }
    }

    // 1. Login-CSRF defense: callback without binding cookie must be rejected.
    const csrfAttempt = await beginGoogle('/api/auth/google/start')
    const noCookieCallback = await app.inject({
      url: `/api/auth/google/callback?state=${csrfAttempt.state}&code=code-csrf`,
    })
    assert.equal(noCookieCallback.statusCode, 302)
    assert.equal(noCookieCallback.headers.location, '/dang-nhap?auth_error=invalid')
    assert.equal(mergeCookies('', noCookieCallback.headers['set-cookie']), '')

    // 2. Unverified email in id_token must be rejected.
    const unverifiedAttempt = await beginGoogle('/api/auth/google/start')
    activeNonces.set('code-unverified', unverifiedAttempt.nonce)
    nextTokenResponse = (nonce) => ({
      id_token: signJwt(privateKey, kid, {
        iss: 'https://accounts.google.com',
        aud: 'google-client-id',
        sub: 'sub-unverified-' + randomUUID(),
        email: 'unverified@gmail.com',
        email_verified: false,
        nonce,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 300,
      }),
    })
    const unverifiedRes = await app.inject({
      url: `/api/auth/google/callback?state=${unverifiedAttempt.state}&code=code-unverified`,
      headers: { cookie: unverifiedAttempt.cookie },
    })
    assert.equal(unverifiedRes.headers.location, '/dang-nhap?auth_error=email_unverified')
    assert.equal(
      (await pool.query("SELECT 1 FROM app_accounts WHERE email = 'unverified@gmail.com'"))
        .rowCount,
      0,
    )

    // 3. Invalid nonce in id_token must be rejected.
    const badNonceAttempt = await beginGoogle('/api/auth/google/start')
    activeNonces.set('code-bad-nonce', 'mismatch-nonce')
    nextTokenResponse = (nonce) => ({
      id_token: signJwt(privateKey, kid, {
        iss: 'https://accounts.google.com',
        aud: 'google-client-id',
        sub: 'sub-bad-nonce-' + randomUUID(),
        email: 'badnonce@gmail.com',
        email_verified: true,
        nonce,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 300,
      }),
    })
    const badNonceRes = await app.inject({
      url: `/api/auth/google/callback?state=${badNonceAttempt.state}&code=code-bad-nonce`,
      headers: { cookie: badNonceAttempt.cookie },
    })
    assert.equal(badNonceRes.headers.location, '/dang-nhap?auth_error=failed')

    // 4. Successful Google OAuth login creates account, binds identity, sets session, and auto-connects Calendar!
    const googleSub = 'sub-' + randomUUID()
    const loginAttempt = await beginGoogle('/api/auth/google/start', '', '/ca-nhan')
    activeNonces.set('code-ok', loginAttempt.nonce)
    nextTokenResponse = (nonce) => ({
      refresh_token: expectedCalendarRefresh,
      scope:
        'openid email profile https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.events.owned',
      id_token: signJwt(privateKey, kid, {
        iss: 'https://accounts.google.com',
        aud: 'google-client-id',
        azp: 'google-client-id',
        sub: googleSub,
        email: googleEmail,
        email_verified: true,
        nonce,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 300,
      }),
    })
    const okCallback = await app.inject({
      url: `/api/auth/google/callback?state=${loginAttempt.state}&code=code-ok`,
      headers: { cookie: loginAttempt.cookie },
    })
    assert.equal(okCallback.statusCode, 302)
    assert.equal(okCallback.headers.location, '/ca-nhan')
    const googleSessionCookie = mergeCookies(loginAttempt.cookie, okCallback.headers['set-cookie'])
    assert.match(googleSessionCookie, /__Host-papa-session=/)
    assert.doesNotMatch(googleSessionCookie, /__Host-papa-oauth=/)

    // Replaying the same callback state must fail.
    const replay = await app.inject({
      url: `/api/auth/google/callback?state=${loginAttempt.state}&code=code-ok`,
      headers: { cookie: loginAttempt.cookie },
    })
    assert.equal(replay.headers.location, '/dang-nhap?auth_error=invalid')

    const whoami = await app.inject({
      url: '/api/auth/session',
      headers: { cookie: googleSessionCookie },
    })
    assert.equal(whoami.json().account.email, googleEmail)
    assert.equal(whoami.json().account.hasPassword, false)
    assert.equal(whoami.json().account.googleLinked, true)
    assert.equal(whoami.json().policyComplete, false)
    await acceptPolicy(app, googleSessionCookie)

    await t.test(
      'the verified Google account can inspect demo status when Demo Mode is enabled',
      async () => {
        const headers = { cookie: googleSessionCookie }
        const status = await app.inject({ url: '/api/demo/status', headers })
        assert.equal(status.statusCode, 200)
        assert.equal(status.json().enabled, true)
      },
    )

    // Calendar works immediately without calling /api/appointments/calendar/connect!
    const calRes = await app.inject({
      url: '/api/appointments/calendar',
      headers: { cookie: googleSessionCookie },
    })
    assert.equal(calRes.statusCode, 200)
    assert.equal(calRes.json().source, 'google')
    assert.equal(calRes.json().status, 'connected')
    assert.equal(calRes.json().canWrite, true)
    assert.equal(calRes.json().events[0].title, 'Lịch tự động sau Google Login')
    assert.equal(calendarListCalls, 1)

    // 5. Account conflict: another Google sub with the same email cannot hijack the existing account.
    const hijackAttempt = await beginGoogle('/api/auth/google/start')
    activeNonces.set('code-hijack', hijackAttempt.nonce)
    nextTokenResponse = (nonce) => ({
      id_token: signJwt(privateKey, kid, {
        iss: 'https://accounts.google.com',
        aud: 'google-client-id',
        sub: 'different-sub-' + randomUUID(),
        email: googleEmail,
        email_verified: true,
        nonce,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 300,
      }),
    })
    const hijackRes = await app.inject({
      url: `/api/auth/google/callback?state=${hijackAttempt.state}&code=code-hijack`,
      headers: { cookie: hijackAttempt.cookie },
    })
    assert.equal(hijackRes.headers.location, '/dang-nhap?auth_error=conflict')

    // 6. Password-signed-in user linking Google explicitly + granular consent without Calendar.
    const workUsername = `work_${randomUUID().slice(0, 8)}`
    const registered = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { origin },
      payload: { username: workUsername, password: 'work-long-password' },
    })
    assert.equal(registered.statusCode, 201)
    let workCookie = mergeCookies('', registered.headers['set-cookie'])
    await acceptPolicy(app, workCookie)
    assert.equal(
      (await app.inject({ url: '/api/auth/session', headers: { cookie: workCookie } })).json()
        .account.googleLinked,
      false,
    )
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/demo/reset',
          headers: { cookie: workCookie, origin },
        })
      ).statusCode,
      403,
    )

    // Linking an already-bound Google identity fails with conflict.
    const conflictLink = await beginGoogle('/api/auth/google/link', workCookie, '/ca-nhan')
    activeNonces.set('code-link-conflict', conflictLink.nonce)
    nextTokenResponse = (nonce) => ({
      id_token: signJwt(privateKey, kid, {
        iss: 'https://accounts.google.com',
        aud: 'google-client-id',
        sub: googleSub,
        email: googleEmail,
        email_verified: true,
        nonce,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 300,
      }),
    })
    const conflictLinkRes = await app.inject({
      url: `/api/auth/google/callback?state=${conflictLink.state}&code=code-link-conflict`,
      headers: { cookie: conflictLink.cookie },
    })
    assert.equal(conflictLinkRes.headers.location, '/ca-nhan?auth_error=conflict')

    // Linking a fresh Google identity without Calendar scope succeeds and preserves login.
    const freshLink = await beginGoogle('/api/auth/google/link', workCookie, '/')
    activeNonces.set('code-link-ok', freshLink.nonce)
    nextTokenResponse = (nonce) => ({
      scope: 'openid email profile',
      id_token: signJwt(privateKey, kid, {
        iss: 'https://accounts.google.com',
        aud: 'google-client-id',
        sub: 'sub-work-' + randomUUID(),
        email: `${randomUUID()}@gmail.com`,
        email_verified: true,
        nonce,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 300,
      }),
    })
    const okLinkRes = await app.inject({
      url: `/api/auth/google/callback?state=${freshLink.state}&code=code-link-ok`,
      headers: { cookie: freshLink.cookie },
    })
    assert.equal(okLinkRes.headers.location, '/')
    workCookie = mergeCookies(freshLink.cookie, okLinkRes.headers['set-cookie'])
    const workSession = await app.inject({
      url: '/api/auth/session',
      headers: { cookie: workCookie },
    })
    assert.equal(workSession.json().account.username, workUsername)
    assert.equal(workSession.json().account.googleLinked, true)
    const workCal = await app.inject({
      url: '/api/appointments/calendar',
      headers: { cookie: workCookie },
    })
    assert.equal(workCal.json().source, 'sample')
    assert.equal(workCal.json().status, 'disconnected')
  },
)

test(
  'Shared GOOGLE_CALENDAR_REDIRECT_URI supports both Google OAuth sign-in and Calendar-only connect',
  { skip: !database },
  async (t) => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const jwk = publicKey.export({ format: 'jwk' })
    const kid = 'shared-cb-key-1'
    const tokenKey = randomBytes(32).toString('base64url')
    const previousEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      GOOGLE_AUTH_REDIRECT_URI: process.env.GOOGLE_AUTH_REDIRECT_URI,
      GOOGLE_CALENDAR_CLIENT_ID: process.env.GOOGLE_CALENDAR_CLIENT_ID,
      GOOGLE_CALENDAR_CLIENT_SECRET: process.env.GOOGLE_CALENDAR_CLIENT_SECRET,
      GOOGLE_CALENDAR_REDIRECT_URI: process.env.GOOGLE_CALENDAR_REDIRECT_URI,
      GOOGLE_CALENDAR_TOKEN_KEY: process.env.GOOGLE_CALENDAR_TOKEN_KEY,
      PAPA_AI: process.env.PAPA_AI,
    }
    process.env.DATABASE_URL = database
    delete process.env.GOOGLE_AUTH_REDIRECT_URI
    process.env.GOOGLE_CALENDAR_CLIENT_ID = 'shared-client-id'
    process.env.GOOGLE_CALENDAR_CLIENT_SECRET = 'shared-client-secret'
    process.env.GOOGLE_CALENDAR_REDIRECT_URI = calendarCallback
    process.env.GOOGLE_CALENDAR_TOKEN_KEY = tokenKey
    process.env.PAPA_AI = '0'
    t.after(() => {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    })

    const nonces = new Map()
    t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === 'https://www.googleapis.com/oauth2/v3/certs') {
        return Response.json({ keys: [{ ...jwk, kid, use: 'sig', alg: 'RS256' }] })
      }
      if (url === 'https://oauth2.googleapis.com/token') {
        const body = options.body
        if (body.get('grant_type') === 'refresh_token') {
          return Response.json({
            access_token: 'cal-token',
            scope: 'https://www.googleapis.com/auth/calendar.events.readonly',
          })
        }
        assert.equal(body.get('redirect_uri'), calendarCallback)
        const code = body.get('code')
        if (code === 'cal-only-code') {
          return Response.json({
            access_token: 'cal-only-access',
            refresh_token: 'cal-only-refresh',
            scope: 'https://www.googleapis.com/auth/calendar.events.readonly',
          })
        }
        return Response.json({
          refresh_token: 'shared-refresh',
          scope:
            'openid email profile https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.events.owned',
          id_token: signJwt(privateKey, kid, {
            iss: 'https://accounts.google.com',
            aud: 'shared-client-id',
            sub: 'shared-sub-' + randomUUID(),
            email: `${randomUUID()}@gmail.com`,
            email_verified: true,
            nonce: nonces.get(code),
            iat: Math.floor(Date.now() / 1000),
            exp: Math.floor(Date.now() / 1000) + 300,
          }),
        })
      }
      if (url.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events')) {
        return Response.json({ items: [] })
      }
      throw new Error('Unexpected fetch: ' + url)
    })

    await runMigrations({ connectionString: database, logger() {} })
    const pool = new pg.Pool({ connectionString: database })
    await pool.query('DELETE FROM app_auth_attempts')
    const app = buildApp({ auth: { enabled: true, origin } })
    t.after(async () => {
      await app.close()
      await pool.end()
    })

    // Unauthenticated API callback without binding cookie must still require login.
    assert.equal(
      (await app.inject({ url: calendarCallback + '?state=' + 'a'.repeat(43) + '&code=x' }))
        .statusCode,
      401,
    )

    // Unauthenticated browser navigation on shared callback without binding cookie redirects cleanly to login.
    const browserNoCookie = await app.inject({
      url: calendarCallback + '?state=' + 'a'.repeat(43) + '&code=x',
      headers: { accept: 'text/html,application/xhtml+xml' },
    })
    assert.equal(browserNoCookie.statusCode, 302)
    assert.equal(browserNoCookie.headers.location, '/dang-nhap?auth_error=invalid')
    assert.equal(browserNoCookie.headers['cache-control'], 'no-store')

    // Start Google login without GOOGLE_AUTH_REDIRECT_URI -> falls back to GOOGLE_CALENDAR_REDIRECT_URI.
    const start = await app.inject({
      method: 'POST',
      url: '/api/auth/google/start',
      headers: { origin },
      payload: { returnTo: '/' },
    })
    const authUrl = new URL(start.json().url)
    assert.equal(authUrl.searchParams.get('redirect_uri'), calendarCallback)
    const state = authUrl.searchParams.get('state')
    nonces.set('shared-login-code', authUrl.searchParams.get('nonce'))
    const loginCookie = mergeCookies('', start.headers['set-cookie'])

    const loginDone = await app.inject({
      url: `${calendarCallback}?state=${state}&code=shared-login-code`,
      headers: { cookie: loginCookie },
    })
    assert.equal(loginDone.statusCode, 302)
    assert.equal(loginDone.headers.location, '/')
    const sessionCookie = mergeCookies(loginCookie, loginDone.headers['set-cookie'])
    await acceptPolicy(app, sessionCookie)
    assert.equal(
      (
        await app.inject({ url: '/api/appointments/calendar', headers: { cookie: sessionCookie } })
      ).json().status,
      'connected',
    )

    // Disconnect Calendar and reconnect via standalone Calendar connect on the exact same callback URI.
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/appointments/calendar/disconnect',
          headers: { origin, cookie: sessionCookie },
          payload: {},
        })
      ).statusCode,
      204,
    )
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/appointments/calendar/connect',
          headers: { origin, cookie: sessionCookie },
          payload: {},
        })
      ).statusCode,
      409,
    )
    await processGoogleRevocations(pool, Buffer.from(tokenKey, 'base64url'), async (url) => {
      assert.equal(url, 'https://oauth2.googleapis.com/revoke')
      return new Response(null, { status: 200 })
    })
    const calConnect = await app.inject({
      method: 'POST',
      url: '/api/appointments/calendar/connect',
      headers: { origin, cookie: sessionCookie },
      payload: {},
    })
    const calState = new URL(calConnect.json().url).searchParams.get('state')
    const calDone = await app.inject({
      url: `${calendarCallback}?state=${calState}&code=cal-only-code`,
      headers: { cookie: sessionCookie },
    })
    assert.equal(calDone.statusCode, 302)
    assert.equal(calDone.headers.location, '/ca-nhan?calendar=connected')
  },
)
