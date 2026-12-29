import { z } from 'zod'

const profileInput = z.object({
  name: z.string().trim().max(90),
  phone: z
    .string()
    .trim()
    .max(30)
    .refine(
      (phone) =>
        !phone || (/^\+?[\d(). -]+$/.test(phone) && /^\d{7,15}$/.test(phone.replace(/\D/g, ''))),
    ),
})
const empty = { name: '', phone: '' }

export function registerPersonalProfile(app, guest, pool, shoppingPreference, options = {}) {
  let available = false
  if (pool)
    app.addHook('onReady', async () => {
      const {
        rows: [schema],
      } = await pool.query("SELECT to_regclass('personal_profiles') IS NOT NULL AS present")
      available = schema.present
    })
  app.get('/api/appointments/profile', async (request, reply) => {
    const recipient = guest(request, reply)
    if (!available) return { profile: empty, available }
    const {
      rows: [profile],
    } = await pool.query(
      'SELECT display_name AS name, phone FROM personal_profiles WHERE recipient = $1',
      [recipient],
    )
    return { profile: profile ?? empty, available }
  })
  app.post('/api/appointments/profile', async (request, reply) => {
    const recipient = guest(request, reply)
    if (!available) return reply.code(503).send()
    const input = profileInput.safeParse(request.body)
    if (!input.success) return reply.code(400).send()
    const { name, phone } = input.data
    await pool.query(
      `INSERT INTO personal_profiles (recipient, display_name, phone) VALUES ($1, $2, $3)
      ON CONFLICT (recipient) DO UPDATE SET display_name = EXCLUDED.display_name, phone = EXCLUDED.phone`,
      [recipient, name, phone],
    )
    return { profile: input.data, available }
  })
  if (options.includeLearnedRoute !== false) {
    app.get('/api/appointments/learned-preferences', async (request, reply) => {
      const recipient = guest(request, reply)
      reply.header('Cache-Control', 'no-store')
      const detailed = request.query?.include === 'summary'
      const learned = await shoppingPreference?.(recipient, detailed)
      return {
        available: Boolean(shoppingPreference),
        shoppingBranch: learned?.shoppingBranch ?? null,
        ...(detailed && {
          summary: learned
            ? {
                confirmedChoices: learned.confirmedChoices ?? 0,
                preferenceVersion: learned.preferenceVersion,
                shoppingSkillVersion: learned.skillVersion,
              }
            : null,
        }),
      }
    })
  }
}
