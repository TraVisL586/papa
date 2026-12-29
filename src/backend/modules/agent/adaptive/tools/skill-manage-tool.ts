import { tool } from 'ai'
import { z } from 'zod'

export type PrivateSkillStore = {
  read(ownerId: string, id: string): Promise<{ version: number; instructions: string } | null>
  write(input: {
    ownerId: string
    id: string
    expectedVersion: number
    instructions: string
    turnId: string
    financeBasis?: { caseId: string; revision: number }
  }): Promise<{ saved: boolean }>
}

export function createSkillManageTool(
  ownerId: string,
  turnId: string,
  store: PrivateSkillStore,
  domain?: 'finance',
) {
  const key = z.enum(['shopping', 'personal', 'finance', 'workshop'])
  const observedVersions = new Map<string, number>()
  return tool({
    description:
      'Đọc skill riêng của tài khoản trước khi ghi phiên bản mới. Bản dùng chung do đội phát hành qua PR.',
    inputSchema: z.discriminatedUnion('action', [
      z.object({ action: z.literal('read'), id: key }),
      z.object({
        action: z.literal('write'),
        id: key,
        expectedVersion: z.number().int().nonnegative(),
        instructions: z.string().trim().min(1).max(1200),
      }),
    ]),
    async execute(input) {
      if (domain && input.id !== domain) return { saved: false }
      if (input.action === 'read') {
        const current = await store.read(ownerId, input.id)
        observedVersions.set(input.id, current?.version ?? 0)
        return current ?? { version: 0, instructions: '' }
      }
      if (observedVersions.get(input.id) !== input.expectedVersion) return { saved: false }
      return store.write({
        ownerId,
        id: input.id,
        expectedVersion: input.expectedVersion,
        instructions: input.instructions,
        turnId,
      })
    },
  })
}
