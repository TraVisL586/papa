import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto'

export function createGuests({
  cookieName = process.env.SESSION_COOKIE_NAME || 'papa_guest',
} = {}) {
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(cookieName)) throw new Error('Invalid SESSION_COOKIE_NAME')
  const secret = process.env.SESSION_SECRET || randomUUID()
  const sign = (id) => createHmac('sha256', secret).update(id).digest('base64url')
  const read = (header, name) => {
    const found = header?.match(
      new RegExp('(?:^|;\\s*)' + name + '=([a-f0-9-]{36})\\.([\\w-]{43})(?:;|$)'),
    )
    return found && timingSafeEqual(Buffer.from(found[2]), Buffer.from(sign(found[1])))
      ? found[1]
      : undefined
  }

  return (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const found = read(request.headers.cookie, cookieName)
    if (found) return found

    const id = randomUUID()
    const secure = process.env.COOKIE_SECURE === '1' ? '; Secure' : ''
    reply.header(
      'Set-Cookie',
      `${cookieName}=${id}.${sign(id)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${secure}`,
    )
    return id
  }
}
