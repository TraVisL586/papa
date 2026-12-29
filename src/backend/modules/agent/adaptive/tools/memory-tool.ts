import { tool } from 'ai'
import { z } from 'zod'

export type PreferenceObservation = {
  id: string
  field: 'shopping.branch' | 'personal.transport'
  value: string
}
export type WritePreference = (input: {
  ownerId: string
  field: PreferenceObservation['field']
  value: string
  evidenceIds: string[]
  turnId: string
}) => Promise<{ saved: boolean }>

export function createMemoryTool(
  ownerId: string,
  turnId: string,
  observations: PreferenceObservation[],
  write: WritePreference,
) {
  return tool({
    description: 'Lưu sở thích suy ra từ ít nhất hai lựa chọn đã xác nhận và có cùng giá trị.',
    inputSchema: z.object({ evidenceIds: z.array(z.string().max(128)).min(2).max(8) }),
    async execute({ evidenceIds }) {
      const matches = [...new Set(evidenceIds)].map((id) =>
        observations.find((item) => item.id === id),
      )
      const first = matches[0]
      if (
        matches.length < 2 ||
        !first ||
        matches.some((item) => !item || item.field !== first.field || item.value !== first.value)
      ) {
        return { saved: false }
      }
      return write({ ownerId, field: first.field, value: first.value, evidenceIds, turnId })
    },
  })
}
