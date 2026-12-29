import assert from 'node:assert/strict'
import pg from 'pg'
import { buildApp } from '../dist/backend/app.js'
import {
  maskSecret,
  sealOwnerSecret,
  unsealOwnerSecret,
} from '../dist/backend/modules/byok/crypto.js'
import { validateSafeEndpointUrl } from '../dist/backend/modules/byok/providers.js'

const { Pool } = pg
const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5436/papa'
const pool = new Pool({ connectionString: DATABASE_URL })
const app = buildApp({ pool })

const TEST_SECRET = ['sk', 'papa', 'test', '9999888877776666'].join('-')

try {
  // 1. Encryption & AAD binding
  const sealed = sealOwnerSecret('owner-a', 'byok:p1', TEST_SECRET)
  assert.ok(!sealed.includes(TEST_SECRET), 'ciphertext must not contain plaintext')
  assert.equal(unsealOwnerSecret('owner-a', 'byok:p1', sealed), TEST_SECRET)
  assert.throws(() => unsealOwnerSecret('owner-b', 'byok:p1', sealed), 'cross-owner AAD must fail')
  assert.equal(maskSecret(TEST_SECRET), '••••6666')

  // 2. SSRF protection (incl. IPv4-mapped IPv6, CGNAT, ULA, and prod loopback gate)
  assert.throws(() => validateSafeEndpointUrl('http://169.254.169.254/latest/meta-data'))
  assert.throws(() => validateSafeEndpointUrl('http://[::ffff:169.254.169.254]/latest/meta-data'))
  assert.throws(() => validateSafeEndpointUrl('https://100.64.0.1/v1'))
  assert.throws(() => validateSafeEndpointUrl('http://[fd00::1]/v1'))
  assert.throws(() => validateSafeEndpointUrl('http://10.0.0.5/v1'))
  assert.throws(() => validateSafeEndpointUrl('http://example.com/v1', { allowLoopback: true }))
  assert.throws(() =>
    validateSafeEndpointUrl('http://127.0.0.1:11434/v1', { allowLoopback: false }),
  )
  assert.equal(
    validateSafeEndpointUrl('http://127.0.0.1:11434/v1', { allowLoopback: true }),
    'http://127.0.0.1:11434/v1',
  )

  // 3. HTTP CRUD + zero secret exposure on GET
  const createRes = await app.inject({
    method: 'POST',
    url: '/api/byok/providers',
    payload: {
      provider: 'openai',
      label: 'Primary OpenAI Test',
      apiKey: TEST_SECRET,
      defaultModel: 'gpt-4.1-mini',
    },
  })
  assert.equal(createRes.statusCode, 201)
  const cookie = createRes.headers['set-cookie']?.toString().split(';')[0]
  const created = createRes.json().provider
  assert.equal(created.hasApiKey, true)
  assert.equal(created.keyHint, '••••6666')
  assert.ok(!createRes.body.includes(TEST_SECRET), 'POST response must never echo raw API key')

  const listRes = await app.inject({
    method: 'GET',
    url: '/api/byok/providers',
    headers: cookie ? { cookie } : {},
  })
  assert.equal(listRes.statusCode, 200)
  assert.ok(!listRes.body.includes(TEST_SECRET), 'GET response must never leak raw API key')
  assert.ok(!listRes.body.includes('api_key_ciphertext'), 'GET must omit ciphertext')

  // Clean up test row
  const delRes = await app.inject({
    method: 'DELETE',
    url: `/api/byok/providers/${created.id}`,
    headers: cookie ? { cookie } : {},
  })
  assert.equal(delRes.statusCode, 200)

  // 4. Reject missing key for cloud provider
  const badRes = await app.inject({
    method: 'POST',
    url: '/api/byok/providers',
    headers: cookie ? { cookie } : {},
    payload: {
      provider: 'anthropic',
      label: 'Missing Key',
      defaultModel: 'claude-sonnet-4-5',
    },
  })
  assert.equal(badRes.statusCode, 400)
  assert.equal(badRes.json().code, 'api-key-required')

  console.log('byok.local.mjs PASS')
} finally {
  await app.close()
  await pool.end()
}
