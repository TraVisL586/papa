import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { transaction } from '../../platform/transaction.mjs'

export const calendarWebhookPath = '/api/appointments/calendar/changes'
const digest = (value) => createHash('sha256').update(value).digest('base64url')

function deliveryAddress(value) {
  try {
    const url = new URL(value)
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === '/' &&
      url.hostname.includes('.') &&
      !/^(?:\d+\.){3}\d+$/.test(url.hostname) &&
      !/\.(?:local|localhost)$/.test(url.hostname)
    )
      return new URL(calendarWebhookPath, url).href
  } catch {
    return undefined
  }
}

export function registerCalendarWatch(
  app,
  pool,
  calendar,
  enqueue,
  origin = process.env.PAPA_PUBLIC_ORIGIN,
) {
  const address = deliveryAddress(origin)
  if (!address || !calendar || !pool) return

  app.post(calendarWebhookPath, async (request, reply) => {
    const id = request.headers['x-goog-channel-id']
    const token = request.headers['x-goog-channel-token']
    const resource = request.headers['x-goog-resource-id']
    const state = request.headers['x-goog-resource-state']
    const message = request.headers['x-goog-message-number']
    if (
      typeof id !== 'string' ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ||
      typeof token !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(token) ||
      typeof resource !== 'string' ||
      !resource ||
      resource.length > 512 ||
      typeof message !== 'string' ||
      !/^[1-9]\d{0,17}$/.test(message) ||
      !['sync', 'exists', 'not_exists'].includes(state)
    )
      return reply.code(401).send()

    const code = await transaction(pool, async (client) => {
      const {
        rows: [channel],
      } = await client.query(
        `SELECT w.recipient, w.calendar_epoch::text AS epoch,
          w.resource_id, w.last_message FROM appointment_calendar_watch_channels w
        JOIN appointment_calendar_connections c ON c.recipient = w.recipient AND c.connected_at = w.calendar_epoch
        WHERE w.id = $1 AND w.token_hash = $2 AND w.expires_at > now() FOR UPDATE OF w`,
        [id, digest(token)],
      )
      if (!channel || (channel.resource_id && channel.resource_id !== resource)) return 401
      if (state === 'sync' || BigInt(channel.last_message) >= BigInt(message)) return 204
      if (!channel.resource_id) return 503
      // The message is acknowledged only when its account's refresh is durably queued.
      await enqueue(channel.recipient, { epoch: channel.epoch }, client)
      await client.query(
        'UPDATE appointment_calendar_watch_channels SET last_message = $2 WHERE id = $1',
        [id, message],
      )
      return 204
    })
    return reply.code(code).send()
  })

  async function ensure(recipient, epoch) {
    const id = randomUUID()
    const token = randomBytes(32).toString('base64url')
    const connection = await transaction(pool, async (client) => {
      const {
        rows: [current],
      } = await client.query(
        `SELECT refresh_token_ciphertext FROM appointment_calendar_connections
        WHERE recipient = $1 AND connected_at = $2 FOR UPDATE`,
        [recipient, epoch],
      )
      if (!current) return
      const active = await client.query(
        `SELECT 1 FROM appointment_calendar_watch_channels
        WHERE recipient = $1 AND calendar_epoch = $2
          AND expires_at > now()
          AND ((resource_id IS NOT NULL AND expires_at > now() + interval '2 hours')
            OR (resource_id IS NULL AND created_at > now() - interval '5 minutes'))
        LIMIT 1`,
        [recipient, epoch],
      )
      if (active.rowCount) return
      await client.query(
        `DELETE FROM appointment_calendar_watch_channels WHERE recipient = $1
        AND (expires_at <= now() OR calendar_epoch <> $2)`,
        [recipient, epoch],
      )
      await client.query(
        `INSERT INTO appointment_calendar_watch_channels
        (id, recipient, calendar_epoch, token_hash, expires_at) VALUES ($1, $2, $3, $4, now() + interval '5 minutes')`,
        [id, recipient, epoch, digest(token)],
      )
      return current
    })
    if (!connection) return

    try {
      const opened = await calendar.watchEvents(
        calendar.unseal(connection.refresh_token_ciphertext, recipient),
        { id, token, address },
      )
      await transaction(pool, async (client) => {
        const current = await client.query(
          `SELECT 1 FROM appointment_calendar_connections
          WHERE recipient = $1 AND connected_at = $2 FOR UPDATE`,
          [recipient, epoch],
        )
        if (!current.rowCount) return
        await client.query(
          `UPDATE appointment_calendar_watch_channels SET resource_id = $2, expires_at = $3
          WHERE id = $1`,
          [id, opened.resource, opened.expiresAt],
        )
        if (opened.rotatedToken)
          await client.query(
            `UPDATE appointment_calendar_connections SET refresh_token_ciphertext = $4
          WHERE recipient = $1 AND connected_at = $2 AND refresh_token_ciphertext = $3`,
            [
              recipient,
              epoch,
              connection.refresh_token_ciphertext,
              calendar.seal(opened.rotatedToken, recipient),
            ],
          )
        // Close the gap between the previous read and registration of the remote channel.
        await enqueue(recipient, { epoch, afterWatch: true }, client)
      })
    } catch (error) {
      app.log.warn({ errorName: error.name }, 'Google Calendar watch unavailable')
    }
  }

  return { ensure }
}
