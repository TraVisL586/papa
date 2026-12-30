import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import pg from 'pg'
import { runMigrations } from '../migrations/migrate.mjs'
import { buildApp } from '../dist/backend/app.js'
import { accountPolicyVersion } from '../dist/backend/platform/auth/privacy.js'

const database = process.env.AUTH_OPS_TEST_DATABASE_URL || process.env.DATABASE_URL
const origin = 'https://papa.example'
const policy = { version: accountPolicyVersion, terms: true, privacy: true }

test(
  'email sessions share account data and durable Ops only within the verified owner',
  { skip: !database },
  async (t) => {
    process.env.DATABASE_URL = database
    process.env.HOST = '127.0.0.1'
    process.env.PAPA_AI = '0'
    process.env.PAPA_WORKER = '0'
    await runMigrations({ connectionString: database, logger() {} })
    const pool = new pg.Pool({ connectionString: database })
    await pool.query('DELETE FROM app_auth_attempts')
    const app = buildApp({ auth: { enabled: true, origin } })
    t.after(async () => {
      await app.close()
      await pool.end()
    })

    const request = (url, payload, headers = {}) =>
      app.inject(
        payload === undefined
          ? { url, headers }
          : { method: 'POST', url, payload, headers: { origin, ...headers } },
      )
    const sessionHeaders = (response) => ({ cookie: response.headers['set-cookie'].split(';')[0] })
    const register = (username, password, returnTo) =>
      request('/api/auth/register', { username, password, returnTo }, { origin })
    const login = (username, password, returnTo) =>
      request('/api/auth/login', { username, password, returnTo }, { origin })

    const primary = 'user_' + randomUUID().slice(0, 8)
    const secret = 'longer-ops-pass-1234'
    assert.equal((await request('/api/ops/jobs')).statusCode, 401)
    assert.equal((await request('/api/chat/conversations')).statusCode, 401)
    assert.equal((await request('/api/health')).statusCode, 200)
    assert.equal(
      (
        await request(
          '/api/auth/register',
          { username: primary, password: secret },
          { origin: 'https://different.example' },
        )
      ).statusCode,
      403,
    )
    assert.equal((await register('ab', secret)).statusCode, 400)
    assert.equal((await register(primary, '123')).statusCode, 400)
    assert.equal((await request('/dang-nhap', undefined, { accept: 'text/html' })).statusCode, 200)

    const signedIn = await register(primary.toUpperCase(), secret, '/hoat-dong-nen')
    assert.equal(signedIn.statusCode, 201)
    assert.equal(signedIn.json().account.username, primary)
    assert.equal(signedIn.json().returnTo, '/hoat-dong-nen')
    assert.match(
      signedIn.headers['set-cookie'],
      /__Host-papa-session=.*HttpOnly; SameSite=Lax; Path=\/; Max-Age=\d+; Secure/,
    )
    assert.equal((await register(primary, 'other-long-password')).statusCode, 409)
    assert.equal((await login(primary, 'wrong-pass')).statusCode, 401)
    assert.equal((await login('unknown_user', secret)).statusCode, 401)

    const first = sessionHeaders(signedIn)
    const signedInAgain = await login(primary, secret, '//different.example')
    assert.equal(signedInAgain.statusCode, 200)
    const second = sessionHeaders(signedInAgain)
    assert.notEqual(first.cookie, second.cookie)
    assert.deepEqual(signedInAgain.json(), { account: signedIn.json().account, returnTo: '/' })

    const strangerRes = await register('stranger_' + randomUUID().slice(0, 8), secret)
    assert.equal(strangerRes.statusCode, 201)
    const stranger = sessionHeaders(strangerRes)
    assert.equal((await request('/api/auth/policy', policy, first)).statusCode, 204)
    assert.equal((await request('/api/auth/policy', policy, stranger)).statusCode, 204)

    const profile = { name: 'Long thử nghiệm', phone: '' }
    assert.equal((await request('/api/appointments/profile', profile, first)).statusCode, 200)
    assert.deepEqual(
      (await request('/api/appointments/profile', undefined, second)).json().profile,
      profile,
    )
    assert.equal(
      (await request('/api/appointments/profile', undefined, stranger)).json().profile.name,
      '',
    )

    const conversationId = randomUUID()
    // Without BYOK or env fallback configured, unified /api/chat returns explicit 422 byok-required.
    const savedKeys = {
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      GOOGLE_GENERATIVE_AI_API_KEY: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      AI_GATEWAY_API_KEY: process.env.AI_GATEWAY_API_KEY,
      PAPA_AI_MODEL: process.env.PAPA_AI_MODEL,
    }
    for (const key of Object.keys(savedKeys)) delete process.env[key]
    try {
      assert.equal(
        (
          await request(
            '/api/chat',
            { id: randomUUID(), conversationId, message: 'Họp lúc mấy giờ?' },
            second,
          )
        ).statusCode,
        422,
      )
    } finally {
      for (const [key, val] of Object.entries(savedKeys)) {
        if (val !== undefined) process.env[key] = val
      }
    }

    // Logout revokes only the logged-out session token.
    assert.equal((await request('/api/auth/logout', {}, first)).statusCode, 204)
    assert.equal(
      (await request('/api/chat/conversations/' + conversationId, undefined, first)).statusCode,
      401,
    )
    assert.equal(
      (await request('/api/chat/conversations/' + conversationId, undefined, second)).statusCode,
      200,
    )

    // Owner isolation across v2 expenses & Ops endpoints.
    assert.equal(
      (
        await request(
          '/api/expenses',
          { amountVnd: 120000, kind: 'expense', category: 'food', note: 'Lunch' },
          second,
        )
      ).statusCode,
      201,
    )
    assert.equal((await request('/api/expenses', undefined, stranger)).json().entries.length, 0)
    assert.equal((await request('/api/expenses', undefined, second)).json().entries.length, 1)
    assert.equal((await request('/api/ops/jobs', undefined, second)).statusCode, 200)
  },
)
