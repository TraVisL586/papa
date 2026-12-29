import assert from 'node:assert/strict'
import crypto, { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import pg from 'pg'
import { runMigrations } from '../migrations/migrate.mjs'
import { buildApp } from '../dist/backend/app.js'
import { cleanupExpiredAuthState, digest } from '../dist/backend/platform/auth/session.js'

const database = process.env.AUTH_OPS_TEST_DATABASE_URL
const origin = 'https://papa.example'

test(
  '028-era legacy email account signs in via email link preserving ID, sets password, and logs in with password',
  { skip: !database },
  async (t) => {
    const prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      HOST: process.env.HOST,
      PAPA_AI: process.env.PAPA_AI,
      RESEND_API_KEY: process.env.RESEND_API_KEY,
      PAPA_AUTH_FROM: process.env.PAPA_AUTH_FROM,
      GOOGLE_AUTH_CLIENT_ID: process.env.GOOGLE_AUTH_CLIENT_ID,
      GOOGLE_AUTH_CLIENT_SECRET: process.env.GOOGLE_AUTH_CLIENT_SECRET,
      GOOGLE_AUTH_REDIRECT_URI: process.env.GOOGLE_AUTH_REDIRECT_URI,
      GOOGLE_CALENDAR_CLIENT_ID: process.env.GOOGLE_CALENDAR_CLIENT_ID,
      GOOGLE_CALENDAR_CLIENT_SECRET: process.env.GOOGLE_CALENDAR_CLIENT_SECRET,
      GOOGLE_CALENDAR_REDIRECT_URI: process.env.GOOGLE_CALENDAR_REDIRECT_URI,
    }
    process.env.DATABASE_URL = database
    process.env.HOST = '127.0.0.1'
    process.env.PAPA_AI = '0'
    delete process.env.RESEND_API_KEY
    delete process.env.PAPA_AUTH_FROM
    delete process.env.GOOGLE_AUTH_CLIENT_ID
    delete process.env.GOOGLE_AUTH_CLIENT_SECRET
    delete process.env.GOOGLE_AUTH_REDIRECT_URI
    delete process.env.GOOGLE_CALENDAR_CLIENT_ID
    delete process.env.GOOGLE_CALENDAR_CLIENT_SECRET
    delete process.env.GOOGLE_CALENDAR_REDIRECT_URI
    t.after(() => {
      for (const [key, value] of Object.entries(prevEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    })

    await runMigrations({ connectionString: database, logger() {} })
    const pool = new pg.Pool({ connectionString: database })

    const noEmailApp = buildApp({ auth: { enabled: true, origin } })
    const sentLinks = []
    const app = buildApp({
      auth: {
        enabled: true,
        origin,
        async sendLink(email, link) {
          sentLinks.push({ email, link })
        },
      },
    })

    const runId = randomUUID().slice(0, 8)
    const testIp = '198.51.100.1'
    const legacyEmail = `legacy-${runId}@example.test`
    const extraEmail = `extra-${runId}@example.test`
    const collisionEmail = `collision-${runId}@example.test`

    t.after(async () => {
      await pool
        .query('DELETE FROM app_auth_attempts WHERE ip_hash = $1', [digest(testIp)])
        .catch(() => {})
      await pool
        .query('DELETE FROM app_login_links WHERE email IN ($1, $2, $3)', [
          legacyEmail,
          extraEmail,
          collisionEmail,
        ])
        .catch(() => {})
      await noEmailApp.close()
      await app.close()
      await pool.end()
    })

    // Without Resend credentials or custom sendLink, emailLinkAvailable must be false and /api/auth/link returns 503.
    const noEmailSession = await noEmailApp.inject({ url: '/api/auth/session' })
    assert.equal(noEmailSession.statusCode, 200)
    assert.equal(noEmailSession.json().emailLinkAvailable, false)
    assert.equal(
      (
        await noEmailApp.inject({
          method: 'POST',
          url: '/api/auth/link',
          remoteAddress: testIp,
          headers: { origin },
          payload: { email: legacyEmail },
        })
      ).statusCode,
      503,
    )

    // With sendLink configured, emailLinkAvailable is true.
    const sessionMeta = await app.inject({ url: '/api/auth/session' })
    assert.equal(sessionMeta.statusCode, 200)
    assert.deepEqual(sessionMeta.json(), {
      required: true,
      account: null,
      available: true,
      passwordAvailable: true,
      emailLinkAvailable: true,
      googleAvailable: false,
    })

    // Simulate a 028-era legacy row migrated through 029 (username = email, password_hash = NULL).
    const {
      rows: [legacyRow],
    } = await pool.query(
      'INSERT INTO app_accounts (email, username) VALUES ($1, $1) RETURNING id',
      [legacyEmail],
    )
    const legacyId = legacyRow.id

    // Password login fails before a password is set.
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          remoteAddress: testIp,
          headers: { origin },
          payload: { username: legacyEmail, password: 'any-password' },
        })
      ).statusCode,
      401,
    )

    // Unauthenticated /api/auth/password is rejected.
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/auth/password',
          remoteAddress: testIp,
          headers: { origin },
          payload: { password: 'new-secret-password' },
        })
      ).statusCode,
      401,
    )

    // Request and exchange single-use login link.
    const linkRes = await app.inject({
      method: 'POST',
      url: '/api/auth/link',
      remoteAddress: testIp,
      headers: { origin },
      payload: { email: legacyEmail.toUpperCase(), returnTo: '/ca-nhan' },
    })
    assert.equal(linkRes.statusCode, 202)
    assert.equal(sentLinks.length, 1)
    assert.equal(sentLinks[0].email, legacyEmail)
    assert.equal(sentLinks[0].link.origin + sentLinks[0].link.pathname, origin + '/dang-nhap')
    const token = new URLSearchParams(sentLinks[0].link.hash.slice(1)).get('token')
    assert.ok(token)

    const verifyRes = await app.inject({
      method: 'POST',
      url: '/api/auth/verify',
      remoteAddress: testIp,
      headers: { origin },
      payload: { token },
    })
    assert.equal(verifyRes.statusCode, 200)
    assert.deepEqual(verifyRes.json(), {
      account: { id: legacyId, username: legacyEmail, email: legacyEmail, hasPassword: false },
      returnTo: '/ca-nhan',
    })
    let cookieHeader = verifyRes.headers['set-cookie'].split(';')[0]

    // Replaying the same login link token fails.
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/auth/verify',
          remoteAddress: testIp,
          headers: { origin },
          payload: { token },
        })
      ).statusCode,
      400,
    )

    // Session reports hasPassword: false until a password is set.
    const prePasswordSession = await app.inject({
      url: '/api/auth/session',
      headers: { cookie: cookieHeader },
    })
    assert.equal(prePasswordSession.statusCode, 200)
    assert.equal(prePasswordSession.json().account.id, legacyId)
    assert.equal(prePasswordSession.json().account.hasPassword, false)
    assert.equal(prePasswordSession.json().policyComplete, false)
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/auth/policy',
          headers: { origin, cookie: cookieHeader },
          payload: { version: prePasswordSession.json().policyVersion, terms: true, privacy: true },
        })
      ).statusCode,
      204,
    )

    // Cross-origin and short passwords are rejected.
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/auth/password',
          remoteAddress: testIp,
          headers: { origin: 'https://evil.example', cookie: cookieHeader },
          payload: { password: 'valid-password' },
        })
      ).statusCode,
      403,
    )
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/auth/password',
          remoteAddress: testIp,
          headers: { origin, cookie: cookieHeader },
          payload: { password: '123' },
        })
      ).statusCode,
      400,
    )

    // Setting initial password onto the exact legacy account ID succeeds.
    const newPassword = 'legacy-secret-password'
    const setRes = await app.inject({
      method: 'POST',
      url: '/api/auth/password',
      remoteAddress: testIp,
      headers: { origin, cookie: cookieHeader },
      payload: { password: newPassword },
    })
    assert.equal(setRes.statusCode, 200)
    cookieHeader = []
      .concat(setRes.headers['set-cookie'])
      .find((value) => value.startsWith('__Host-papa-session='))
      .split(';')[0]
    assert.deepEqual(setRes.json(), {
      account: {
        id: legacyId,
        username: legacyEmail,
        email: legacyEmail,
        hasPassword: true,
        googleLinked: false,
      },
    })

    // Session now reflects hasPassword: true, and resetting via /api/auth/password is rejected with 409.
    const postPasswordSession = await app.inject({
      url: '/api/auth/session',
      headers: { cookie: cookieHeader },
    })
    assert.equal(postPasswordSession.json().account.hasPassword, true)
    const repeatSet = await app.inject({
      method: 'POST',
      url: '/api/auth/password',
      remoteAddress: testIp,
      headers: { origin, cookie: cookieHeader },
      payload: { password: 'another-password' },
    })
    assert.equal(repeatSet.statusCode, 409)
    assert.deepEqual(repeatSet.json(), { code: 'password-already-set' })

    // Log out and sign back in using username + password; account ID stays identical.
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/auth/logout',
          remoteAddress: testIp,
          headers: { origin, cookie: cookieHeader },
          payload: {},
        })
      ).statusCode,
      204,
    )
    const passwordLoginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: testIp,
      headers: { origin },
      payload: { username: legacyEmail, password: newPassword },
    })
    assert.equal(passwordLoginRes.statusCode, 200)
    assert.equal(passwordLoginRes.json().account.id, legacyId)
    assert.equal(passwordLoginRes.json().account.hasPassword, true)

    // Concurrent POST /api/auth/password on an email-only account allows only one writer (200 + 409).
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/auth/link',
          remoteAddress: testIp,
          headers: { origin },
          payload: { email: extraEmail },
        })
      ).statusCode,
      202,
    )
    const extraToken = new URLSearchParams(sentLinks.at(-1).link.hash.slice(1)).get('token')
    const extraVerify = await app.inject({
      method: 'POST',
      url: '/api/auth/verify',
      remoteAddress: testIp,
      headers: { origin },
      payload: { token: extraToken },
    })
    assert.equal(extraVerify.statusCode, 200)
    const extraCookie = extraVerify.headers['set-cookie'].split(';')[0]
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/auth/policy',
          headers: { origin, cookie: extraCookie },
          payload: { version: prePasswordSession.json().policyVersion, terms: true, privacy: true },
        })
      ).statusCode,
      204,
    )
    const concurrentSet = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/auth/password',
        remoteAddress: testIp,
        headers: { origin, cookie: extraCookie },
        payload: { password: 'password-one-1234' },
      }),
      app.inject({
        method: 'POST',
        url: '/api/auth/password',
        remoteAddress: testIp,
        headers: { origin, cookie: extraCookie },
        payload: { password: 'password-two-1234' },
      }),
    ])
    assert.deepEqual(concurrentSet.map((res) => res.statusCode).sort(), [200, 409])

    // An unverified username-only account matching an email address does not cause a 500 or hijack on /api/auth/verify.
    const collisionReg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: testIp,
      headers: { origin },
      payload: { username: collisionEmail, password: 'owner-account-password' },
    })
    assert.equal(collisionReg.statusCode, 201)
    await app.inject({
      method: 'POST',
      url: '/api/auth/link',
      remoteAddress: testIp,
      headers: { origin },
      payload: { email: collisionEmail },
    })
    const collisionToken = new URLSearchParams(sentLinks.at(-1).link.hash.slice(1)).get('token')
    const collisionVerify = await app.inject({
      method: 'POST',
      url: '/api/auth/verify',
      remoteAddress: testIp,
      headers: { origin },
      payload: { token: collisionToken },
    })
    assert.equal(collisionVerify.statusCode, 400)
    assert.deepEqual(collisionVerify.json(), { code: 'invalid-link' })
  },
)

test(
  'login and register enforce per-account and per-IP rate limits with 429 + Retry-After before calling scrypt',
  { skip: !database },
  async (t) => {
    const prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      HOST: process.env.HOST,
      PAPA_AI: process.env.PAPA_AI,
    }
    process.env.DATABASE_URL = database
    process.env.HOST = '127.0.0.1'
    process.env.PAPA_AI = '0'
    t.after(() => {
      for (const [key, value] of Object.entries(prevEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    })

    let scryptCalls = 0
    const originalScrypt = crypto.scrypt
    t.mock.method(crypto, 'scrypt', (...args) => {
      scryptCalls += 1
      return originalScrypt(...args)
    })

    await runMigrations({ connectionString: database, logger() {} })
    const pool = new pg.Pool({ connectionString: database })
    const app = buildApp({ auth: { enabled: true, origin } })

    const prefix = randomUUID().slice(0, 8)
    const usedIps = []
    const trackedIp = (suffix) => {
      const ip = `198.51.100.${suffix}`
      usedIps.push(ip)
      return ip
    }

    t.after(async () => {
      if (usedIps.length) {
        await pool
          .query('DELETE FROM app_auth_attempts WHERE ip_hash = ANY($1::bytea[])', [
            usedIps.map((ip) => digest(ip)),
          ])
          .catch(() => {})
      }
      await pool
        .query('DELETE FROM app_auth_attempts WHERE account_key LIKE $1', [`rl_${prefix}_%`])
        .catch(() => {})
      await app.close()
      await pool.end()
    })

    const postAuth = (path, payload, remoteAddress) =>
      app.inject({
        method: 'POST',
        url: path,
        remoteAddress,
        headers: { origin },
        payload,
      })

    // 1. Login per-account rate limit: max 8 failed attempts per normalized username in 15 minutes.
    const lockedUser = `rl_${prefix}_acct`
    const userSecret = 'correct-pass-123'
    assert.equal(
      (
        await postAuth(
          '/api/auth/register',
          { username: lockedUser, password: userSecret },
          trackedIp(10),
        )
      ).statusCode,
      201,
    )

    scryptCalls = 0
    for (let i = 0; i < 8; i++) {
      const username = i % 2 === 0 ? lockedUser.toUpperCase() : lockedUser
      const res = await postAuth(
        '/api/auth/login',
        { username, password: 'wrong-password' },
        trackedIp(11 + i),
      )
      assert.equal(res.statusCode, 401)
      assert.deepEqual(res.json(), { code: 'invalid-credentials' })
    }
    assert.equal(scryptCalls, 8)

    scryptCalls = 0
    const lockedLogin = await postAuth(
      '/api/auth/login',
      { username: lockedUser, password: userSecret },
      trackedIp(19),
    )
    assert.equal(lockedLogin.statusCode, 429)
    assert.deepEqual(lockedLogin.json(), { code: 'rate-limited' })
    const acctRetryAfter = Number(lockedLogin.headers['retry-after'])
    assert.ok(Number.isInteger(acctRetryAfter) && acctRetryAfter >= 1 && acctRetryAfter <= 900)
    assert.equal(scryptCalls, 0, 'scrypt must NOT run when login per-account rate limit trips')

    // Valid logins do not count toward the 8-failure per-account limit.
    const happyUser = `rl_${prefix}_happy`
    assert.equal(
      (
        await postAuth(
          '/api/auth/register',
          { username: happyUser, password: userSecret },
          trackedIp(20),
        )
      ).statusCode,
      201,
    )
    for (let i = 0; i < 9; i++) {
      const ok = await postAuth(
        '/api/auth/login',
        { username: happyUser, password: userSecret },
        trackedIp(21 + i),
      )
      assert.equal(ok.statusCode, 200)
    }

    // 2. Login per-IP rate limit: max 30 total login attempts per IP in 15 minutes.
    const loginHotIp = trackedIp(50)
    scryptCalls = 0
    for (let i = 0; i < 30; i++) {
      const res = await postAuth(
        '/api/auth/login',
        { username: `rl_${prefix}_ipuser_${i}`, password: 'wrong-password' },
        loginHotIp,
      )
      assert.equal(res.statusCode, 401)
    }
    assert.equal(scryptCalls, 30)

    scryptCalls = 0
    const ipLoginBlocked = await postAuth(
      '/api/auth/login',
      { username: `rl_${prefix}_ipuser_31`, password: 'wrong-password' },
      loginHotIp,
    )
    assert.equal(ipLoginBlocked.statusCode, 429)
    assert.deepEqual(ipLoginBlocked.json(), { code: 'rate-limited' })
    const ipLoginRetry = Number(ipLoginBlocked.headers['retry-after'])
    assert.ok(Number.isInteger(ipLoginRetry) && ipLoginRetry >= 1 && ipLoginRetry <= 900)
    assert.equal(scryptCalls, 0, 'scrypt must NOT run when login per-IP rate limit trips')

    // A different IP is unaffected.
    assert.equal(
      (
        await postAuth(
          '/api/auth/login',
          { username: `rl_${prefix}_ipuser_31`, password: 'wrong-password' },
          trackedIp(51),
        )
      ).statusCode,
      401,
    )

    // 3. Register per-account rate limit: max 5 attempts per normalized username in 15 minutes.
    const regUser = `rl_${prefix}_regacct`
    assert.equal(
      (
        await postAuth(
          '/api/auth/register',
          { username: regUser, password: userSecret },
          trackedIp(60),
        )
      ).statusCode,
      201,
    )
    for (let i = 0; i < 4; i++) {
      const dup = await postAuth(
        '/api/auth/register',
        { username: regUser.toUpperCase(), password: userSecret },
        trackedIp(61 + i),
      )
      assert.equal(dup.statusCode, 409)
      assert.deepEqual(dup.json(), { code: 'username-taken' })
    }
    scryptCalls = 0
    const regAcctBlocked = await postAuth(
      '/api/auth/register',
      { username: regUser, password: userSecret },
      trackedIp(65),
    )
    assert.equal(regAcctBlocked.statusCode, 429)
    assert.deepEqual(regAcctBlocked.json(), { code: 'rate-limited' })
    const regAcctRetry = Number(regAcctBlocked.headers['retry-after'])
    assert.ok(Number.isInteger(regAcctRetry) && regAcctRetry >= 1 && regAcctRetry <= 900)
    assert.equal(scryptCalls, 0, 'scrypt must NOT run when register per-account rate limit trips')

    // 4. Register per-IP rate limit: max 20 attempts per IP in 15 minutes.
    const regHotIp = trackedIp(70)
    scryptCalls = 0
    for (let i = 0; i < 20; i++) {
      const created = await postAuth(
        '/api/auth/register',
        { username: `rl_${prefix}_ipreg_${i}`, password: userSecret },
        regHotIp,
      )
      assert.equal(created.statusCode, 201)
    }
    assert.equal(scryptCalls, 20)

    scryptCalls = 0
    const regIpBlocked = await postAuth(
      '/api/auth/register',
      { username: `rl_${prefix}_ipreg_21`, password: userSecret },
      regHotIp,
    )
    assert.equal(regIpBlocked.statusCode, 429)
    assert.deepEqual(regIpBlocked.json(), { code: 'rate-limited' })
    const regIpRetry = Number(regIpBlocked.headers['retry-after'])
    assert.ok(Number.isInteger(regIpRetry) && regIpRetry >= 1 && regIpRetry <= 900)
    assert.equal(scryptCalls, 0, 'scrypt must NOT run when register per-IP rate limit trips')

    // 5. cleanupExpiredAuthState purges >1 day app_auth_attempts while keeping recent attempts.
    const cleanupKey = `rl_${prefix}_cleanup`
    await pool.query(
      `INSERT INTO app_auth_attempts (action, account_key, ip_hash, succeeded, created_at)
     VALUES ('login', $1, $2, false, now() - interval '2 days'),
            ('login', $1, $2, false, now() - interval '1 hour')`,
      [cleanupKey, digest('198.51.100.99')],
    )
    await cleanupExpiredAuthState(pool)
    const { rows: remaining } = await pool.query(
      'SELECT created_at FROM app_auth_attempts WHERE account_key = $1',
      [cleanupKey],
    )
    assert.equal(remaining.length, 1)
  },
)
