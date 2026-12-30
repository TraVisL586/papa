import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { CalendarRequestError, createGoogleCalendar } from './google-calendar.mjs'
import { registerAppointmentCases } from './cases.mjs'
import { registerCalendarWatch } from './calendar-watch.mjs'
import {
  accountPolicyVersion,
  calendarRevocationBlocks,
  hasCurrentPolicy,
  queueGoogleRevocation,
  recordPolicy,
} from '../../platform/auth/privacy.ts'
import { voiceConfigured } from './voice.mjs'
import { transaction } from '../../platform/transaction.mjs'
import { registerCalendarLoader } from '../agent/tools/check-calendar-fit.mjs'
import { personalDemoEnabled } from '../../platform/demo-mode.ts'

const day = 24 * 60 * 60 * 1000
const callbackPath = '/api/appointments/calendar/callback'
const localCalendarOrigin = 'https://calendar-return.invalid'
const oauthQuery = z.object({
  state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code: z.string().min(1).max(4096).optional(),
  error: z.string().max(128).optional(),
})
const target = { caseId: z.string().uuid(), etag: z.string().min(1).max(200) }
const eventFields = {
  title: z.string().trim().min(1).max(300),
  startAt: z.string().datetime({ offset: true }),
  endAt: z.string().datetime({ offset: true }),
  location: z.string().trim().max(1000),
}
const createEvent = z
  .object({
    action: z.literal('create'),
    requestId: z.string().uuid(),
    confirm: z.literal(true),
    ...eventFields,
  })
  .strict()
const practiceCreateEvent = createEvent.extend({ online: z.boolean().optional() })
const practiceChange = z
  .discriminatedUnion('action', [
    practiceCreateEvent,
    z
      .object({
        action: z.literal('update'),
        confirm: z.literal(true),
        ...target,
        ...eventFields,
        online: z.boolean().optional(),
      })
      .strict(),
    z.object({ action: z.literal('cancel'), confirm: z.literal(true), ...target }).strict(),
  ])
  .refine(
    (input) => input.action === 'cancel' || Date.parse(input.endAt) > Date.parse(input.startAt),
  )
const calendarChange = z
  .discriminatedUnion('action', [
    createEvent,
    z
      .object({ action: z.literal('update'), confirm: z.literal(true), ...target, ...eventFields })
      .strict(),
    z.object({ action: z.literal('cancel'), confirm: z.literal(true), ...target }).strict(),
  ])
  .refine(
    (input) => input.action === 'cancel' || Date.parse(input.endAt) > Date.parse(input.startAt),
  )

function calendarReturn(value) {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    /[\\\s]/.test(value)
  )
    return new URL('/ca-nhan', localCalendarOrigin)
  const url = new URL(value, localCalendarOrigin)
  return url.origin === localCalendarOrigin && (url.pathname === '/' || url.pathname === '/ca-nhan')
    ? url
    : new URL('/ca-nhan', localCalendarOrigin)
}

function digest(value) {
  return createHash('sha256').update(value).digest('base64url')
}

const demoAppointmentInput = z
  .object({
    overdue: z.boolean().optional(),
    waitForReminder: z.boolean().optional(),
    cardOnly: z.boolean().optional(),
    quick: z.boolean().optional(),
  })
  .strict()
  .default({})

function sampleEvents(now) {
  const tomorrowInVietnam = new Date(now.getTime() + day).toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Ho_Chi_Minh',
  })
  return [
    {
      id: 'youth-house',
      title: 'Gặp đối tác tại Nhà Văn hóa Thanh Niên',
      status: 'in-person',
      location: 'Nhà Văn hóa Thanh Niên, Quận 1, TP.HCM',
      hour: '14',
    },
    {
      id: 'online',
      title: 'Họp nhóm online',
      status: 'online',
      location: '',
      hour: '16',
      preparation: {
        notes: 'Chốt các việc tuần tới và những mục cần cả nhóm quyết định.',
        joinUrl: null,
      },
    },
    {
      id: 'cancelled',
      title: 'Hẹn đã hủy',
      status: 'cancelled',
      location: 'Quận 1, TP. Hồ Chí Minh',
      hour: '17',
    },
  ].map(({ hour, preparation = null, ...event }) => ({
    ...event,
    source: 'sample',
    startAt: new Date(`${tomorrowInVietnam}T${hour}:00:00+07:00`).toISOString(),
    endAt: new Date(`${tomorrowInVietnam}T${hour}:30:00+07:00`).toISOString(),
    allDayDate: null,
    updatedAt: null,
    preparation,
  }))
}

export function registerAppointments(app, guest, services, requireAccountPolicy = false) {
  const pool = services?.pool
  const foregroundReads = new Map()
  const localCalendarAvailable = () => cases.available?.() === true
  const trialAvailable = () =>
    (process.env.NODE_ENV !== 'production' || personalDemoEnabled()) && localCalendarAvailable()
  const calendar = createGoogleCalendar(
    {
      clientId: process.env.GOOGLE_CALENDAR_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CALENDAR_CLIENT_SECRET,
      redirectUri: process.env.GOOGLE_CALENDAR_REDIRECT_URI,
      tokenKey: process.env.GOOGLE_CALENDAR_TOKEN_KEY,
    },
    fetch,
    (fields) =>
      app.log.warn(fields, 'Google Calendar disabled: incomplete or invalid OAuth configuration'),
  )

  async function connectionFor(recipient) {
    if (!pool) return { available: false }
    try {
      const {
        rows: [connection],
      } = await pool.query(
        `SELECT refresh_token_ciphertext, can_write, synced_at, connected_at::text AS epoch
        FROM appointment_calendar_connections WHERE recipient = $1`,
        [recipient],
      )
      return { available: true, connection }
    } catch (error) {
      if (error.code === '42P01') return { available: false }
      throw error
    }
  }

  const watch = registerCalendarWatch(app, pool, calendar, (recipient, options, client) =>
    cases.enqueueCalendarRefresh(recipient, options, client),
  )
  const cases = registerAppointmentCases(
    app,
    guest,
    services,
    refreshGoogle,
    Boolean(watch),
    requireAccountPolicy ? accountPolicyVersion : null,
  )
  async function refreshGoogle(recipient, { epoch, manageWatch = false, watchOnly = false } = {}) {
    if (!calendar) return false
    if (requireAccountPolicy && !(await hasCurrentPolicy(pool, recipient))) return
    const { connection } = await connectionFor(recipient)
    if (epoch && connection?.epoch !== epoch) return true
    if (!connection) return false
    if (watchOnly) {
      await watch?.ensure(recipient, connection.epoch)
      return true
    }
    const result = await readGoogle(recipient, connection, new Date())
    if (result.status === 'connected' && manageWatch)
      await watch?.ensure(recipient, connection.epoch)
    return result.status === 'connected' || Boolean(epoch && result.status === 'reauthorize')
  }

  async function changeCalendar(recipient, action) {
    return transaction(pool, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 11))', [recipient])
      return action(client)
    })
  }

  async function readGoogle(recipient, connection, now, signal) {
    const storedToken = connection.refresh_token_ciphertext
    try {
      const token = calendar.unseal(storedToken, recipient)
      const { events, rotatedToken } = await calendar.listEvents(
        token,
        now,
        new Date(now.getTime() + 7 * day),
        signal,
      )
      const saved = await cases.syncEvents(recipient, 'google', events, now, {
        storedToken,
        nextToken: rotatedToken ? calendar.seal(rotatedToken, recipient) : storedToken,
      })
      if (!saved) return { status: 'connection-changed' }
      return {
        source: 'google',
        status: 'connected',
        canConnect: true,
        canWrite: connection.can_write,
        events: saved,
        epoch: connection.epoch,
      }
    } catch (error) {
      if (!(error instanceof CalendarRequestError)) throw error
      if (error.reason === 'authorization-expired' || error.reason === 'scope-missing') {
        try {
          calendar.invalidateAccessToken(calendar.unseal(storedToken, recipient))
        } catch {}
        const removed = await changeCalendar(recipient, async (client) => {
          const result = await client.query(
            `DELETE FROM appointment_calendar_connections
            WHERE recipient = $1 AND refresh_token_ciphertext = $2 AND
              (snapshot_attempt_at IS NULL OR snapshot_attempt_at <= $3)`,
            [recipient, storedToken, now],
          )
          if (result.rowCount) await cases.purgeGoogle(recipient, client)
          return result.rowCount
        })
        if (!removed) return { status: 'connection-changed' }
        return {
          source: 'sample',
          status: 'reauthorize',
          canConnect: true,
          canWrite: false,
          events: await loadSample(recipient, now),
        }
      }
      await pool.query(
        `UPDATE appointment_calendar_connections SET synced_at = NULL, snapshot_attempt_at = $3
        WHERE recipient = $1 AND refresh_token_ciphertext = $2
          AND (snapshot_attempt_at IS NULL OR snapshot_attempt_at <= $3)`,
        [recipient, storedToken, now],
      )
      return {
        source: 'google',
        status: 'unavailable',
        canConnect: true,
        canWrite: connection.can_write,
        events: [],
      }
    }
  }

  async function loadCalendar(recipient, sample = false, signal) {
    const now = new Date()
    const { available, connection } = await connectionFor(recipient)
    const canConnect = Boolean(available && calendar)
    if (!connection || sample || !canConnect) {
      const status = !connection ? 'disconnected' : canConnect ? 'connected' : 'unavailable'
      const events = connection && !sample ? [] : await loadSample(recipient, now)
      return {
        source: 'sample',
        status,
        canConnect,
        canWrite: connection?.can_write === true,
        events,
      }
    }
    const result = await readGoogle(recipient, connection, now, signal)
    if (watch && result.status === 'connected' && !connection.synced_at) {
      await cases.enqueueCalendarRefresh(recipient, { epoch: connection.epoch, watchOnly: true })
    }
    return result
  }

  async function loadSample(recipient, now) {
    const [sample, practice] = await Promise.all([
      cases.syncEvents(recipient, 'sample', sampleEvents(now), now),
      cases.listPracticeEvents?.(recipient, now) ?? [],
    ])
    return [...practice, ...sample].sort((a, b) => a.startAt.localeCompare(b.startAt))
  }

  app.get('/api/appointments/calendar/capabilities', async (request, reply) => {
    const recipient = guest(request, reply)
    const { available, connection } = await connectionFor(recipient)
    const localCalendar = localCalendarAvailable()
    return {
      google:
        !available || !calendar
          ? 'unavailable'
          : connection?.can_write
            ? 'write'
            : connection
              ? 'read'
              : 'connect',
      practice: localCalendar,
      localCalendar,
      trial: trialAvailable(),
      model: process.env.PAPA_AI === '1',
      voice: voiceConfigured(),
    }
  })

  app.post('/api/appointments/calendar/practice', async (request, reply) => {
    const recipient = guest(request, reply)
    if (!localCalendarAvailable()) return reply.code(503).send({ code: 'practice-unavailable' })
    const parsed = practiceChange.safeParse(request.body)
    if (!parsed.success) return reply.code(400).send()
    const { action } = parsed.data
    if (action === 'create') {
      const { requestId: id, title, location, startAt, endAt, online } = parsed.data
      const event = {
        id,
        title,
        location,
        startAt: new Date(startAt).toISOString(),
        endAt: new Date(endAt).toISOString(),
        source: 'sample',
        practice: true,
        organizedHere: true,
        etag: 'practice-v1',
        status: online ? 'online' : location ? 'in-person' : 'missing-location',
        allDayDate: null,
        updatedAt: null,
        preparation: null,
      }
      const created = await cases.createPracticeEvent(recipient, event)
      return created
        ? reply.code(201).send(created)
        : reply.code(409).send({ code: 'draft-already-saved' })
    }
    if (action === 'update') {
      const { caseId, etag, title, location, startAt, endAt, online } = parsed.data
      const result = await cases.updatePracticeEvent(recipient, {
        caseId,
        etag,
        title,
        location,
        startAt: new Date(startAt).toISOString(),
        endAt: new Date(endAt).toISOString(),
        online,
      })
      return result.ok
        ? reply.code(200).send(result.data)
        : reply.code(result.status).send({ code: result.code })
    }
    const result = await cases.cancelPracticeEvent(recipient, {
      caseId: parsed.data.caseId,
      etag: parsed.data.etag,
    })
    return result.ok
      ? reply.code(200).send(result.data)
      : reply.code(result.status).send({ code: result.code })
  })

  app.get('/api/appointments/calendar', async (request, reply) => {
    const recipient = guest(request, reply)
    const sample = request.query?.source === 'sample'
    const key = `${recipient}:${sample}`
    let load = foregroundReads.get(key)
    if (!load) {
      load = loadCalendar(recipient, sample)
        .then((result) =>
          result.status === 'connection-changed' ? loadCalendar(recipient, sample) : result,
        )
        .finally(() => foregroundReads.delete(key))
      foregroundReads.set(key, load)
    }
    const { epoch: _epoch, ...result } = await load
    return result.status === 'connection-changed' ? reply.code(409).send(result) : result
  })

  app.post('/api/appointments/calendar/demo', async (request, reply) => {
    const recipient = guest(request, reply)
    const parsedBody = demoAppointmentInput.safeParse(request.body ?? {})
    if (!parsedBody.success) return reply.code(400).send({ code: 'invalid-demo-request' })
    const body = parsedBody.data
    const overdue = body.overdue === true
    if ((body.waitForReminder === true || overdue) && !trialAvailable())
      return reply.code(503).send({ code: 'practice-unavailable' })
    const now = new Date()
    const minute = 60_000
    const cardOnly = body.cardOnly === true
    // The fixture uses a 30-minute route and a five-minute buffer.
    // `cardOnly` places start 60m out (leaveAt +25m, outside 8m auto-ring lead) for interactive button/chat demo.
    // `overdue` places start 22m out (past recommended departure) so Chat Home immediately surfaces the overdue fallback flow.
    // Leaving 6 minutes before departure triggers urgent voice calls immediately (<= 8m lead) while leaving time to complete the call.
    const quick = body.quick === true || body.waitForReminder === true
    const start = cardOnly
      ? now.getTime() + 60 * minute
      : overdue
        ? now.getTime() + 22 * minute
        : quick
          ? now.getTime() + 41 * minute
          : Math.ceil(now.getTime() / minute) * minute + 41 * minute
    const event = {
      ...sampleEvents(now)[0],
      id: `${cardOnly ? 'card' : overdue ? 'overdue' : 'urgent'}-${start}-${randomBytes(3).toString('hex')}`,
      title: cardOnly
        ? 'Hẹn mẫu tại Nhà Văn hóa Thanh Niên (Thẻ & Chat)'
        : overdue
          ? 'Hẹn sắp diễn ra tại Nhà Văn hóa Thanh Niên (Quá giờ đi)'
          : 'Hẹn thử sắp đến tại Nhà Văn hóa Thanh Niên',
      ...(body.waitForReminder === true || overdue ? { reminderTrial: true } : {}),
      startAt: new Date(start).toISOString(),
      endAt: new Date(start + 30 * minute).toISOString(),
    }
    const noticeAt =
      !cardOnly && !overdue && body.waitForReminder === true
        ? new Date(now.getTime() + 12_000).toISOString()
        : undefined
    const path = await cases.prepareSample(recipient, event, now, noticeAt, { overdue })
    if (!path) return reply.code(503).send()
    return reply.code(201).send({ path })
  })

  app.post('/api/appointments/calendar/connect', async (request, reply) => {
    const recipient = guest(request, reply)
    const { available } = await connectionFor(recipient)
    if (!calendar || !available) return reply.code(503).send({ status: 'not-configured' })
    if (await calendarRevocationBlocks(pool, recipient))
      return reply.code(409).send({ code: 'calendar-revocation-pending' })

    const write = request.body?.write === true
    const state = randomBytes(32).toString('base64url')
    const verifier = randomBytes(32).toString('base64url')
    const back = calendarReturn(request.body?.returnTo)
    await pool.query(
      `INSERT INTO appointment_calendar_authorizations (recipient, state_hash, verifier, expires_at, write_requested, return_to)
      VALUES ($1, $2, $3, now() + interval '10 minutes', $4, $5) ON CONFLICT (recipient) DO UPDATE
      SET state_hash = EXCLUDED.state_hash, verifier = EXCLUDED.verifier, expires_at = EXCLUDED.expires_at,
        write_requested = EXCLUDED.write_requested, return_to = EXCLUDED.return_to`,
      [recipient, digest(state), verifier, write, back.pathname + back.search],
    )
    return { url: calendar.authorizationUrl(state, verifier, write) }
  })

  app.get(callbackPath, async (request, reply) => {
    const recipient = guest(request, reply)
    reply.header('Referrer-Policy', 'no-referrer')
    const parsed = oauthQuery.safeParse(request.query)
    const back = (outcome, returnTo) => {
      const url = calendarReturn(returnTo)
      url.searchParams.set('calendar', outcome)
      return reply.redirect(url.pathname + url.search)
    }
    if (!calendar || !pool || !parsed.success) return back('invalid')

    const { state, code, error } = parsed.data
    const stateHash = digest(state)
    const {
      rows: [pending],
    } = await pool.query(
      `SELECT verifier, write_requested, return_to FROM appointment_calendar_authorizations
      WHERE recipient = $1 AND state_hash = $2 AND expires_at > now()`,
      [recipient, stateHash],
    )
    if (!pending) return back('invalid')
    const returnTo = pending.return_to

    if (error || !code) {
      await pool.query(
        'DELETE FROM appointment_calendar_authorizations WHERE recipient = $1 AND state_hash = $2',
        [recipient, stateHash],
      )
      return back(
        error === 'access_denied'
          ? pending.write_requested
            ? 'write-denied'
            : 'denied'
          : 'invalid',
        returnTo,
      )
    }
    let grant
    const {
      rows: [exchange],
    } = await pool.query('SELECT clock_timestamp()::text AS started_at')
    try {
      grant = await calendar.exchange(code, pending.verifier, pending.write_requested)
    } catch (error) {
      if (!(error instanceof CalendarRequestError)) throw error
      if (error.reason === 'write-scope-missing') {
        await pool.query(
          'DELETE FROM appointment_calendar_authorizations WHERE recipient = $1 AND state_hash = $2',
          [recipient, stateHash],
        )
        return back('write-denied', returnTo)
      }
      return back('failed', returnTo)
    }

    const sealedToken = calendar.seal(grant.refreshToken, recipient)
    const stored = await changeCalendar(recipient, async (client) => {
      if (await calendarRevocationBlocks(client, recipient, exchange.started_at)) return false
      const result = await client.query(
        `WITH consumed AS (
        DELETE FROM appointment_calendar_authorizations
        WHERE recipient = $1 AND state_hash = $2 AND expires_at > now() RETURNING recipient
      ) INSERT INTO appointment_calendar_connections (recipient, refresh_token_ciphertext, can_write)
      SELECT recipient, $3, $4 FROM consumed ON CONFLICT (recipient) DO UPDATE
      SET refresh_token_ciphertext = EXCLUDED.refresh_token_ciphertext, connected_at = now(),
        synced_at = NULL, snapshot_attempt_at = NULL, can_write = EXCLUDED.can_write,
        google_identity_hash = NULL RETURNING connected_at::text AS epoch`,
        [recipient, stateHash, sealedToken, grant.canWrite],
      )
      if (result.rowCount) {
        await recordPolicy(client, recipient, 'calendar-read', true)
        await recordPolicy(client, recipient, 'calendar-write', grant.canWrite)
        await cases.purgeGoogle(recipient, client)
        if (watch)
          await cases.enqueueCalendarRefresh(recipient, { epoch: result.rows[0].epoch }, client)
      }
      return result.rowCount
    })
    if (!stored) return back('invalid', returnTo)
    return back(grant.canWrite ? 'write-connected' : 'connected', returnTo)
  })

  app.post('/api/appointments/calendar/change', async (request, reply) => {
    const recipient = guest(request, reply)
    const parsed = calendarChange.safeParse(request.body)
    if (!parsed.success) return reply.code(400).send()
    if (!pool || !calendar) return reply.code(503).send({ code: 'calendar-unconfigured' })
    const { action } = parsed.data
    const [code, reason] = await changeCalendar(recipient, async (client) => {
      const {
        rows: [connection],
      } = await client.query(
        `SELECT refresh_token_ciphertext, can_write, connected_at::text AS epoch FROM appointment_calendar_connections
        WHERE recipient = $1 FOR UPDATE`,
        [recipient],
      )
      if (!connection?.can_write) return [403, 'write-permission-required']
      let id
      if (action === 'create') {
        id = createHash('sha256')
          .update(recipient + ':' + parsed.data.requestId)
          .digest('hex')
      } else {
        const {
          rows: [item],
        } = await client.query(
          `SELECT event_ref, event FROM appointment_cases
          WHERE recipient = $1 AND id = $2 AND source = 'google'`,
          [recipient, parsed.data.caseId],
        )
        if (!item) return [404, 'appointment-unavailable']
        if (item.event.etag !== parsed.data.etag || item.event.status === 'cancelled')
          return [409, 'event-changed']
        if (!item.event.organizedHere || !item.event.startAt || !item.event.endAt)
          return [403, 'appointment-read-only']
        id = item.event_ref
      }
      try {
        const token = calendar.unseal(connection.refresh_token_ciphertext, recipient)
        const rotated = await calendar.writeEvent(token, { ...parsed.data, id })
        await client.query(
          `UPDATE appointment_calendar_connections SET synced_at = NULL, snapshot_attempt_at = $2,
          refresh_token_ciphertext = $3 WHERE recipient = $1`,
          [
            recipient,
            new Date(),
            rotated ? calendar.seal(rotated, recipient) : connection.refresh_token_ciphertext,
          ],
        )
        await client.query('SAVEPOINT refresh_after_calendar_write')
        try {
          await cases.enqueueCalendarRefresh(recipient, { epoch: connection.epoch }, client)
        } catch (error) {
          await client.query('ROLLBACK TO SAVEPOINT refresh_after_calendar_write')
          app.log.warn({ errorName: error.name }, 'Could not queue refresh after Calendar write')
        }
        await client.query('RELEASE SAVEPOINT refresh_after_calendar_write')
        return [204]
      } catch (error) {
        if (!(error instanceof CalendarRequestError)) throw error
        if (error.reason === 'event-changed') return [409, error.reason]
        if (
          ['scope-missing', 'write-scope-missing', 'authorization-expired'].includes(error.reason)
        ) {
          calendar.invalidateAccessToken(
            calendar.unseal(connection.refresh_token_ciphertext, recipient),
          )
          await client.query(
            'UPDATE appointment_calendar_connections SET can_write = false WHERE recipient = $1',
            [recipient],
          )
          return [403, 'write-permission-required']
        }
        return [503, 'calendar-unavailable']
      }
    })
    return reply.code(code).send(reason ? { code: reason } : undefined)
  })

  app.post('/api/appointments/calendar/disconnect', async (request, reply) => {
    const recipient = guest(request, reply)
    const { available } = await connectionFor(recipient)
    if (!available) return reply.code(503).send({ status: 'not-configured' })
    await changeCalendar(recipient, async (client) => {
      const {
        rows: [deleted],
      } = await client.query(
        `WITH cancelled AS (DELETE FROM appointment_calendar_authorizations WHERE recipient = $1)
        DELETE FROM appointment_calendar_connections WHERE recipient = $1 RETURNING refresh_token_ciphertext, google_identity_hash`,
        [recipient],
      )
      if (deleted?.refresh_token_ciphertext) {
        await queueGoogleRevocation(
          client,
          recipient,
          deleted.refresh_token_ciphertext,
          deleted.google_identity_hash,
        )
        await recordPolicy(client, recipient, 'calendar-read', false)
        await recordPolicy(client, recipient, 'calendar-write', false)
        try {
          calendar?.invalidateAccessToken(
            calendar.unseal(deleted.refresh_token_ciphertext, recipient),
          )
        } catch {}
      }
      await cases.purgeGoogle(recipient, client)
    })
    return reply.code(204).send()
  })

  async function loadConnectedCalendar(recipient, signal) {
    const { available, connection } = await connectionFor(recipient)
    if (!available || !connection || !calendar) return null
    return loadCalendar(recipient, false, signal)
  }

  registerCalendarLoader(app, loadConnectedCalendar)

  return {
    loadCalendar,
    loadConnectedCalendar,
    isSampleCase: cases.isSampleCase,
    readChatCases: cases.readChatCases,
    prepareChatPlan: cases.prepareChatPlan,
    recommendChatPlan: cases.recommendChatPlan,
  }
}
