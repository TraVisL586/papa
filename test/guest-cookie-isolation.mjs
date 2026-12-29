import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { createGuests } from '../src/backend/platform/guest.mjs'

const original = process.env.SESSION_SECRET
const apps = []
function app(secret, cookieName) {
  process.env.SESSION_SECRET = secret
  const guest = createGuests({ cookieName })
  const server = Fastify()
  server.get('/session', (request, reply) => ({ owner: guest(request, reply) }))
  apps.push(server)
  return server
}
try {
  const finance = app('finance-test-secret', 'papa_finance_3089')
  const other = app('other-test-secret', 'papa_guest')
  const first = await finance.inject('/session')
  const financeCookie = first.headers['set-cookie'].split(';')[0]
  assert.ok(financeCookie.startsWith('papa_finance_3089='))
  const second = await other.inject({ url: '/session', headers: { cookie: financeCookie } })
  const otherCookie = second.headers['set-cookie'].split(';')[0]
  assert.ok(otherCookie.startsWith('papa_guest='))
  const headers = { cookie: financeCookie + '; ' + otherCookie }
  const restored = await finance.inject({ url: '/session', headers })
  assert.equal(
    restored.json().owner,
    first.json().owner,
    'other local app must not replace Finance owner',
  )
  assert.equal(restored.headers['set-cookie'], undefined)
  assert.equal((await other.inject({ url: '/session', headers })).json().owner, second.json().owner)
  const foreignOnly = await finance.inject({ url: '/session', headers: { cookie: otherCookie } })
  assert.notEqual(
    foreignOnly.json().owner,
    second.json().owner,
    'foreign cookie must never be adopted',
  )
  assert.ok(foreignOnly.headers['set-cookie'].startsWith('papa_finance_3089='))
  assert.throws(() => createGuests({ cookieName: 'bad;cookie' }), /Invalid SESSION_COOKIE_NAME/)
  console.log('PASS isolated cookie names retain local owners and never adopt foreign cookies')
} finally {
  await Promise.all(apps.map((server) => server.close()))
  if (original === undefined) delete process.env.SESSION_SECRET
  else process.env.SESSION_SECRET = original
}
