import { z } from 'zod'
import { createAdaptiveRepository } from '../agent/memory/adaptive-repository.js'

const validFields = new Set([
  'shopping.allergy_diet',
  'shopping.taste',
  'shopping.equipment',
  'shopping.branch',
  'personal.transport',
  'personal.origin',
  'personal.communication_style',
  'personal.routine',
  'study.focus_hours',
  'study.courses',
  'finance.savings_goal',
  'workshop.interests',
  'workshop.schedule',
  'workshop.budget',
])

const deleteInput = z
  .object({
    field: z
      .string()
      .trim()
      .refine((value) => validFields.has(value)),
  })
  .strict()

export function registerLearnedPreferences(app, guest, pool, sharedRepository, shoppingPreference) {
  const repository = sharedRepository ?? createAdaptiveRepository(pool ?? null)
  let available = !pool
  if (pool) {
    app.addHook('onReady', async () => {
      const {
        rows: [schema],
      } = await pool.query(
        "SELECT (to_regclass('agent_conversational_memories') IS NOT NULL OR to_regclass('agent_adaptive_preferences') IS NOT NULL) AS present",
      )
      available = Boolean(schema?.present)
    })
  }

  app.get('/api/appointments/learned-preferences', async (request, reply) => {
    const recipient = guest(request, reply)
    reply.header('Cache-Control', 'no-store')
    const detailed = request.query?.include === 'summary'
    const [items, learned] = await Promise.all([
      available ? repository.listLearnedPreferences(recipient) : Promise.resolve([]),
      shoppingPreference ? shoppingPreference(recipient, detailed) : Promise.resolve(null),
    ])
    const isAvailable = available || Boolean(shoppingPreference)
    return {
      items,
      available: isAvailable,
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

  app.delete('/api/appointments/learned-preferences', async (request, reply) => {
    const recipient = guest(request, reply)
    reply.header('Cache-Control', 'no-store')
    if (!available) return reply.code(503).send({ error: 'Sở thích đã học chưa sẵn sàng.' })
    const rawField = request.query?.field ?? request.body?.field
    const parsed = deleteInput.safeParse({ field: rawField })
    if (!parsed.success) return reply.code(400).send({ error: 'Trường sở thích không hợp lệ.' })
    await repository.deleteLearnedPreference(recipient, parsed.data.field)
    const items = await repository.listLearnedPreferences(recipient)
    return { items, available: true }
  })

  return repository
}
