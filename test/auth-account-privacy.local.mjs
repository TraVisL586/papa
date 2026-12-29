import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import pg from 'pg'
import { runMigrations } from '../migrations/migrate.mjs'
import { buildApp } from '../dist/backend/app.js'
import { accountPolicyVersion } from '../dist/backend/platform/auth/privacy.js'
import { processGoogleRevocations } from '../dist/backend/platform/auth/google-revocation.js'
import { sealToken } from '../dist/backend/platform/auth/token-seal.js'
import { createAdaptiveRepository } from '../dist/backend/modules/agent/memory/adaptive-repository.js'

const database = process.env.AUTH_OPS_TEST_DATABASE_URL
const origin = 'https://papa.example'
const cookieFrom = (response) =>
  []
    .concat(response.headers['set-cookie'])
    .find((value) => value.startsWith('__Host-papa-session='))
    .split(';')[0]

test(
  'account policy, optional memory, reauthentication, export and erasure share server-side state',
  { skip: !database },
  async (t) => {
    process.env.PAPA_AI = '0'
    await runMigrations({ connectionString: database, logger() {} })
    const pool = new pg.Pool({ connectionString: database })
    await pool.query('DELETE FROM app_auth_attempts')
    const app = buildApp({ pool, auth: { enabled: true, origin } })
    t.after(async () => {
      await app.close()
      await pool.end()
    })
    const request = (url, { method = 'GET', cookie, payload, source = origin } = {}) =>
      app.inject({
        url,
        method,
        payload,
        headers: { ...(source && { origin: source }), ...(cookie && { cookie }) },
      })
    const post = (url, payload, cookie) => request(url, { method: 'POST', payload, cookie })
    const username = 'qa_' + randomUUID().slice(0, 8)
    const password = 'purple beret and maple cold brew'
    const changedPassword = 'blue paint and a second espresso'
    const registered = await post('/api/auth/register', { username, password })
    assert.equal(registered.statusCode, 201, registered.body)
    const { id } = registered.json().account
    const first = cookieFrom(registered)
    const policy = { version: accountPolicyVersion, terms: true, privacy: true }
    assert.equal(
      (await request('/api/auth/session', { cookie: first })).json().aiMemoryEnabled,
      false,
    )
    assert.equal(
      (await request('/api/chat', { cookie: first })).json().code,
      'account-policy-required',
    )
    assert.equal(
      (await post('/api/auth/policy', { ...policy, version: 'older' }, first)).statusCode,
      409,
    )
    assert.equal(
      (
        await request('/api/auth/policy', {
          method: 'POST',
          payload: policy,
          cookie: first,
          source: null,
        })
      ).statusCode,
      403,
    )
    assert.equal((await post('/api/auth/policy', policy, first)).statusCode, 204)
    assert.equal((await post('/api/auth/policy', policy, first)).statusCode, 204)
    assert.equal(
      (await pool.query('SELECT 1 FROM app_account_policy_events WHERE account_id=$1', [id]))
        .rowCount,
      2,
    )

    const second = cookieFrom(await post('/api/auth/login', { username, password }))
    const sessions = (await request('/api/auth/settings', { cookie: first })).json().sessions
    assert.equal(sessions.length, 2)
    assert.equal(
      (
        await post(
          '/api/auth/sessions/revoke',
          { id: sessions.find((session) => !session.current).id },
          first,
        )
      ).statusCode,
      204,
    )
    assert.equal((await request('/api/auth/session', { cookie: second })).json().account, null)
    await pool.query(
      "UPDATE app_sessions SET authenticated_at=now()-interval '6 minutes' WHERE account_id=$1",
      [id],
    )
    assert.equal(
      (await request('/api/auth/data/export', { cookie: first })).json().code,
      'reauth-required',
    )
    const fresh = cookieFrom(await post('/api/auth/login', { username, password }))
    const changed = await request('/api/auth/password', {
      method: 'PATCH',
      payload: { password: changedPassword },
      cookie: fresh,
    })
    assert.equal(changed.statusCode, 200, changed.body)
    const current = cookieFrom(changed)
    assert.equal((await request('/api/auth/session', { cookie: fresh })).json().account, null)
    assert.equal((await post('/api/auth/login', { username, password })).statusCode, 401)

    assert.equal((await post('/api/auth/memory', { enabled: true }, current)).statusCode, 204)
    const memory = createAdaptiveRepository(pool, true)
    const oldGrant = await memory.readMemoryGrant(id)
    assert.ok(oldGrant)
    await pool.query(
      "INSERT INTO personal_profiles (recipient,display_name,phone) VALUES ($1,'Test profile','')",
      [id],
    )
    await pool.query(
      `INSERT INTO agent_conversational_memories (owner_id, field, value, version, evidence)
    VALUES ($1,'shopping.branch','test preference',1,'{}')`,
      [id],
    )
    const key = randomBytes(32)
    await pool.query(
      'INSERT INTO appointment_calendar_connections (recipient,refresh_token_ciphertext) VALUES ($1,$2)',
      [id, sealToken(key, 'calendar-fixture', id)],
    )
    await pool.query(
      `INSERT INTO owner_ai_providers (owner_id, provider, label, api_key_ciphertext, default_model)
       VALUES ($1, 'openai', 'Test BYOK', 'byok-cipher-fixture', 'gpt-4.1-mini')`,
      [id],
    )
    await pool.query(
      `INSERT INTO mcp_servers (owner_id, slug, name, transport, endpoint_url, headers_ciphertext, env_ciphertext)
       VALUES ($1, 'test-mcp', 'Test MCP', 'streamable_http', 'https://example.com/mcp', 'mcp-header-fixture', 'mcp-env-fixture')`,
      [id],
    )
    await pool.query(
      `INSERT INTO standing_goals (owner_id, title, description, domain, priority, status, linked_sources, next_check_at)
       VALUES ($1, 'Track UIT capstone', 'Keep final demo milestones clear', 'study', 'high', 'active', '["study_ics","calendar"]'::jsonb, now() + interval '1 day')`,
      [id],
    )
    await pool.query(
      `INSERT INTO outbound_channels (owner_id, kind, label, target_id, endpoint_url, secret_ciphertext, secret_hint, enabled, min_severity)
       VALUES ($1, 'webhook', 'Test Webhook', NULL, 'https://hooks.example.com/papa', 'outbound-cipher-fixture', '****x9', true, 'attention')`,
      [id],
    )
    await pool.query(
      `INSERT INTO os_notification_events (owner_id, app_name, group_label, title, body_preview, received_at, dedupe_key)
       VALUES ($1, 'Zalo', 'Capstone Group', 'Meeting note', 'Review slides at 18:00', now(), 'privacy-notif-1')`,
      [id],
    )
    await pool.query(
      `INSERT INTO llm_rpd_usage (owner_id, usage_date, provider, model_id, purpose, requests_count, prompt_tokens, completion_tokens, estimated_cost_usd)
       VALUES ($1, CURRENT_DATE, 'openrouter', 'nvidia/nemotron-3.5-super-vl:free', 'triage_pass1', 3, 1200, 400, 0)`,
      [id],
    )
    await pool.query(
      `INSERT INTO owner_ai_usage_budgets (owner_id, budget_mode, daily_request_limit, daily_spend_limit_usd, daily_token_limit, chat_reserve_pct)
       VALUES ($1, 'spend_usd', 900, 2.0000, 1000000, 20)`,
      [id],
    )
    await pool.query(
      `INSERT INTO agent_conversation_summaries (recipient, conversation_id, summary, covered_count, last_turn_id)
       VALUES ($1, $2::uuid, 'Summary fixture', 10, NULL)`,
      [id, randomUUID()],
    )
    const exported = await request('/api/auth/data/export', { cookie: current })
    assert.equal(exported.statusCode, 200, exported.body)
    assert.equal(exported.json().account.id, id)
    assert.equal(exported.json().agent_conversational_memories.length, 1)
    assert.equal(exported.json().personal_profiles[0].display_name, 'Test profile')
    assert.equal(exported.json().appointment_calendar_connections.length, 1)
    assert.equal(exported.json().standing_goals.length, 1)
    assert.equal(exported.json().outbound_channels.length, 1)
    assert.equal(exported.json().os_notification_events.length, 1)
    assert.equal(exported.json().llm_rpd_usage.length, 1)
    assert.equal(exported.json().owner_ai_usage_budgets.length, 1)
    assert.equal(exported.json().agent_conversation_summaries.length, 1)
    assert.doesNotMatch(
      exported.body,
      /password_hash|refresh_token_ciphertext|calendar-fixture|api_key_ciphertext|headers_ciphertext|env_ciphertext|secret_ciphertext|byok-cipher-fixture|mcp-header-fixture|mcp-env-fixture|outbound-cipher-fixture/,
    )
    assert.equal((await post('/api/auth/memory', { enabled: false }, current)).statusCode, 204)
    const disabled = (await request('/api/auth/data/export', { cookie: current })).json()
    assert.equal(disabled.agent_conversational_memories.length, 0)
    assert.equal(disabled.agent_conversation_summaries.length, 0)
    assert.equal(disabled.personal_profiles.length, 1)
    assert.equal((await post('/api/auth/memory', { enabled: true }, current)).statusCode, 204)
    assert.notEqual(await memory.readMemoryGrant(id), oldGrant)
    assert.equal(
      (
        await memory.writeTaskMemory(
          {
            ownerId: id,
            field: 'shopping.branch',
            value: 'Old preference',
            evidence: { turnId: randomUUID(), conversationId: randomUUID(), quote: 'old' },
          },
          oldGrant,
        )
      ).saved,
      false,
    )

    const deleted = await post('/api/auth/data/delete', { confirm: true }, current)
    assert.equal(deleted.statusCode, 202, deleted.body)
    const { receipt } = deleted.json()
    const status = () => post('/api/auth/deletion/status', { token: receipt })
    assert.deepEqual((await status()).json(), { local: 'complete', google: 'pending' })
    assert.equal((await request('/api/auth/session', { cookie: current })).json().account, null)
    assert.equal(
      (await pool.query('SELECT 1 FROM personal_profiles WHERE recipient=$1', [id])).rowCount,
      0,
    )
    assert.equal(
      (await pool.query('SELECT 1 FROM owner_ai_providers WHERE owner_id=$1', [id])).rowCount,
      0,
    )
    assert.equal(
      (await pool.query('SELECT 1 FROM mcp_servers WHERE owner_id=$1', [id])).rowCount,
      0,
    )
    assert.equal(
      (await pool.query('SELECT 1 FROM standing_goals WHERE owner_id=$1', [id])).rowCount,
      0,
    )
    assert.equal(
      (await pool.query('SELECT 1 FROM outbound_channels WHERE owner_id=$1', [id])).rowCount,
      0,
    )
    assert.equal(
      (await pool.query('SELECT 1 FROM os_notification_events WHERE owner_id=$1', [id])).rowCount,
      0,
    )
    assert.equal(
      (await pool.query('SELECT 1 FROM llm_rpd_usage WHERE owner_id=$1', [id])).rowCount,
      0,
    )
    assert.equal(
      (await pool.query('SELECT 1 FROM owner_ai_usage_budgets WHERE owner_id=$1', [id])).rowCount,
      0,
    )
    await assert.rejects(
      pool.query(
        "INSERT INTO personal_profiles (recipient,display_name,phone) VALUES ($1,'Late write','')",
        [id],
      ),
      { code: '23503' },
    )
    await processGoogleRevocations(pool, key, async () => new Response(null, { status: 503 }))
    assert.deepEqual((await status()).json(), { local: 'complete', google: 'pending' })
    await pool.query('UPDATE app_google_revocations SET retry_at=now() WHERE recipient=$1', [id])
    await processGoogleRevocations(pool, key, async (_url, request) => {
      assert.equal(request.body.get('token'), 'calendar-fixture')
      return new Response(null, { status: 200 })
    })
    assert.deepEqual((await status()).json(), { local: 'complete', google: 'complete' })
    assert.equal(
      (
        await pool.query('SELECT token_ciphertext FROM app_google_revocations WHERE recipient=$1', [
          id,
        ])
      ).rows[0].token_ciphertext,
      null,
    )
  },
)
