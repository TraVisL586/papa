import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'
import { PgBoss } from 'pg-boss'
import { runMigrations } from '../migrations/migrate.mjs'
import { buildApp } from '../dist/backend/app.js'
import { accountPolicyVersion } from '../dist/backend/platform/auth/privacy.js'
import { createGoogleCalendar } from '../dist/backend/modules/appointments/google-calendar.mjs'

const database = process.env.CALENDAR_WATCH_TEST_DATABASE_URL
const origin = 'https://calendar-watch.example'
const webhook = '/api/appointments/calendar/changes'

async function until(read, matches) {
  for (let index = 0; index < 70; index++) {
    const result = await read()
    if (matches(result)) return result
    await delay(100)
  }
  assert.fail('Calendar worker did not reach the expected state')
}

test(
  'Calendar watch queues only the changed account and backs off healthy channels',
  { skip: !database },
  async (t) => {
    process.env.DATABASE_URL = database
    process.env.PAPA_PUBLIC_ORIGIN = origin
    process.env.PAPA_AI = '0'
    const oauth = {
      clientId: 'fixture-app',
      clientSecret: 'fixture-value',
      redirectUri: origin + '/api/appointments/calendar/callback',
      tokenKey: randomBytes(32).toString('base64url'),
    }
    process.env.GOOGLE_CALENDAR_CLIENT_ID = oauth.clientId
    process.env.GOOGLE_CALENDAR_CLIENT_SECRET = oauth.clientSecret
    process.env.GOOGLE_CALENDAR_REDIRECT_URI = oauth.redirectUri
    process.env.GOOGLE_CALENDAR_TOKEN_KEY = oauth.tokenKey
    await runMigrations({ connectionString: database, logger() {} })
    const pool = new pg.Pool({ connectionString: database })
    const boss = new PgBoss(database)
    await boss.start()
    t.after(() => pool.end())
    t.after(() => boss.stop())
    const calendars = createGoogleCalendar(oauth)
    const watches = []
    const reads = new Map()
    const remoteEvents = new Map()

    let app

    async function notice(watch, message = '2', state = 'exists', patch = {}) {
      return app.inject({
        method: 'POST',
        url: webhook,
        headers: {
          'x-goog-channel-id': watch.id,
          'x-goog-channel-token': watch.token,
          'x-goog-resource-id': watch.resource,
          'x-goog-message-number': message,
          'x-goog-resource-state': state,
          ...patch,
        },
      })
    }

    t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
      const url = new URL(input)
      if (url.hostname === 'oauth2.googleapis.com') {
        return Response.json({
          access_token: options.body.get('refresh_token'),
          expires_in: 3600,
          scope: 'https://www.googleapis.com/auth/calendar.events.readonly',
        })
      }
      assert.equal(url.hostname, 'www.googleapis.com')
      const account = options.headers.Authorization.split(' ').at(-1)
      if (url.pathname.endsWith('/events/watch')) {
        const body = JSON.parse(options.body)
        assert.equal(body.address, origin + webhook)
        assert.equal(body.type, 'web_hook')
        const watch = { ...body, account, resource: 'resource:' + account }
        assert.equal((await notice(watch, '1', 'sync')).statusCode, 204)
        watches.push(watch)
        return Response.json({
          id: body.id,
          resourceId: watch.resource,
          expiration: String(Date.now() + 86_400_000),
        })
      }
      reads.set(account, (reads.get(account) ?? 0) + 1)
      return Response.json({ items: remoteEvents.get(account) ?? [] })
    })
    app = buildApp({ auth: { enabled: true, origin } })
    t.after(() => app.close())
    await app.ready()

    async function connect(checkPolicy = false) {
      const username = 'watch_' + randomUUID().slice(0, 8)
      const created = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: { origin },
        payload: { username, password: 'watch-calendar-password' },
      })
      assert.equal(created.statusCode, 201)
      const owner = created.json().account.id
      const cookie = created.headers['set-cookie'].split(';')[0]
      const {
        rows: [connection],
      } = await pool.query(
        `INSERT INTO appointment_calendar_connections (recipient, refresh_token_ciphertext)
      VALUES ($1, $2) RETURNING connected_at::text AS epoch`,
        [owner, calendars.seal(owner, owner)],
      )
      if (checkPolicy) {
        const dormant = await boss.send('appointments-refresh', {
          recipient: owner,
          epoch: connection.epoch,
        })
        await until(
          () => boss.getJobById('appointments-refresh', dormant),
          (job) => job?.state === 'completed',
        )
        assert.equal(reads.has(owner), false)
      }
      const policy = await app.inject({
        method: 'POST',
        url: '/api/auth/policy',
        headers: { origin, cookie },
        payload: { version: accountPolicyVersion, terms: true, privacy: true },
      })
      assert.equal(policy.statusCode, 204, policy.body)
      await boss.send('appointments-refresh', { recipient: owner, epoch: connection.epoch })
      return { owner, cookie, epoch: connection.epoch }
    }
    const a = await connect(true)
    const b = await connect()
    await until(
      () => Promise.resolve([reads.get(a.owner), reads.get(b.owner)]),
      (list) => list.every((count) => count === 2),
    )
    const first = watches.find((watch) => watch.account === a.owner)
    const second = watches.find((watch) => watch.account === b.owner)
    assert.ok(first && second)
    assert.equal(
      (await notice(first, '2', 'exists', { 'x-goog-channel-token': 's'.repeat(43) })).statusCode,
      401,
    )
    assert.equal(
      (await notice(first, '2', 'exists', { 'x-goog-resource-id': second.resource })).statusCode,
      401,
    )
    assert.equal(reads.get(a.owner), 2)

    const start = Date.now() + 20 * 60_000
    const title = 'Cuộc hẹn tạo ngoài ứng dụng'
    remoteEvents.set(a.owner, [
      {
        id: 'incoming',
        summary: title,
        status: 'confirmed',
        start: { dateTime: new Date(start).toISOString() },
        end: { dateTime: new Date(start + 3600_000).toISOString() },
      },
    ])
    assert.deepEqual(
      (await Promise.all([notice(first), notice(first)])).map((response) => response.statusCode),
      [204, 204],
    )
    const inbox = (cookie) =>
      app
        .inject({ url: '/api/inbox', headers: { cookie } })
        .then((response) => response.json().items)
    const updates = await until(
      () => inbox(a.cookie),
      (items) => items.some((item) => item.title === 'Có cuộc hẹn mới sắp bắt đầu'),
    )
    assert.equal(updates.filter((item) => item.title === 'Có cuộc hẹn mới sắp bắt đầu').length, 1)
    assert.equal(reads.get(a.owner), 3)
    assert.equal(reads.get(b.owner), 2)
    assert.deepEqual(await inbox(b.cookie), [])

    const schedule = (await boss.getSchedules()).find((row) => row.name === 'appointments-refresh')
    assert.equal(schedule.cron, '*/5 * * * *')
    await pool.query(
      `UPDATE appointment_calendar_connections
    SET synced_at = now() - interval '7 minutes', snapshot_attempt_at = now() - interval '7 minutes' WHERE recipient IN ($1,$2)`,
      [a.owner, b.owner],
    )
    await pool.query(
      "UPDATE appointment_calendar_watch_channels SET expires_at = now() - interval '1 second' WHERE id = $1",
      [second.id],
    )
    const recovery = await boss.send('appointments-refresh')
    await until(
      () => boss.getJobById('appointments-refresh', recovery),
      (job) => job?.state === 'completed',
    )
    await until(
      () => Promise.resolve(reads.get(b.owner)),
      (count) => count >= 4,
    )
    assert.equal(reads.get(a.owner), 3)
    assert.equal(watches.filter((watch) => watch.account === b.owner).length, 2)

    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/appointments/calendar/disconnect',
          headers: { origin, cookie: a.cookie },
          payload: {},
        })
      ).statusCode,
      204,
    )
    assert.equal((await notice(first, '3')).statusCode, 401)
  },
)
