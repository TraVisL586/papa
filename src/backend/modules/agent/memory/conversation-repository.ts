import type { Pool, PoolClient } from 'pg'

export const defaultConversationId = '00000000-0000-0000-0000-000000000000'
const historyLimit = 64

type Turn = {
  id: string
  message: string
  createdAt: string | Date
  response: Record<string, unknown>
}

export type ConversationSummaryRecord = {
  summary: string
  coveredCount: number
  lastTurnId: string | null
}

export function createConversationRepository() {
  const memory = new Map<string, Turn[]>()
  const summaryMemory = new Map<string, ConversationSummaryRecord>()
  const key = (owner: string, conversation: string) => owner + ':' + conversation

  return {
    async summaries(db: Pool | null, owner: string) {
      if (!db) {
        const prefix = owner + ':'
        return [...memory.entries()]
          .filter(([id, turns]) => id.startsWith(prefix) && turns.length)
          .sort(
            ([idA, turnsA], [idB, turnsB]) =>
              new Date(turnsB.at(-1)!.createdAt).getTime() -
                new Date(turnsA.at(-1)!.createdAt).getTime() || idA.localeCompare(idB),
          )
          .slice(0, 30)
          .map(([id, turns]) => ({
            id: id.slice(prefix.length),
            title: turns[0].message.slice(0, 60),
            lastMessage: turns.at(-1)!.message.slice(0, 120),
            turnCount: turns.length,
            updatedAt: turns.at(-1)!.createdAt,
            ...(turns[0].response.conversationMode
              ? { mode: turns[0].response.conversationMode }
              : {}),
          }))
      }
      const { rows } = await db.query<{
        id: string
        title: string
        lastMessage: string | null
        turnCount: number
        mode: string | null
        updatedAt: Date
      }>(
        `SELECT id, title, last_message AS "lastMessage", turn_count AS "turnCount", mode, latest AS "updatedAt" FROM (
        SELECT DISTINCT ON (conversation_id) conversation_id AS id, left(message, 60) AS title,
          last_value(left(message, 120)) OVER (
            PARTITION BY conversation_id ORDER BY created_at, id
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
          ) AS last_message,
          count(*) OVER (PARTITION BY conversation_id)::int AS turn_count,
          response->>'conversationMode' AS mode,
          max(created_at) OVER (PARTITION BY conversation_id) AS latest
        FROM agent_chat_turns WHERE recipient = $1 AND created_at > now() - interval '7 days'
        ORDER BY conversation_id, created_at, id
      ) conversations ORDER BY latest DESC, id LIMIT 30`,
        [owner],
      )
      return rows.map(({ id, title, lastMessage, turnCount, mode, updatedAt }) => ({
        id,
        title,
        ...(lastMessage ? { lastMessage } : {}),
        turnCount,
        updatedAt,
        ...(mode ? { mode } : {}),
      }))
    },
    async list(db: Pool | PoolClient | null, owner: string, conversation: string): Promise<Turn[]> {
      if (!db) return memory.get(key(owner, conversation)) ?? []
      const { rows } = await db.query<Turn>(
        `SELECT id, message, response, created_at AS "createdAt"
        FROM agent_chat_turns WHERE recipient = $1 AND conversation_id = $2
        AND created_at > now() - interval '7 days'
        ORDER BY created_at DESC, id DESC LIMIT $3`,
        [owner, conversation, historyLimit],
      )
      return rows.reverse()
    },
    async append(db: PoolClient | null, owner: string, conversation: string, turn: Turn) {
      if (db) {
        const {
          rows: [saved],
        } = await db.query<{ createdAt: Date }>(
          `INSERT INTO agent_chat_turns
          (recipient, conversation_id, id, message, response) VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (recipient, conversation_id, id) DO UPDATE
          SET message = EXCLUDED.message, response = EXCLUDED.response, created_at = clock_timestamp()
          WHERE agent_chat_turns.created_at <= now() - interval '7 days'
          RETURNING created_at AS "createdAt"`,
          [owner, conversation, turn.id, turn.message, turn.response],
        )
        await db.query(
          `DELETE FROM agent_chat_turns WHERE recipient = $1 AND conversation_id = $2 AND
          id IN (
            SELECT id FROM agent_chat_turns WHERE recipient = $1 AND conversation_id = $2
            ORDER BY created_at DESC, id DESC OFFSET $3)`,
          [owner, conversation, historyLimit],
        )
        if (!saved) {
          const {
            rows: [existing],
          } = await db.query<Turn>(
            `SELECT id, message, response, created_at AS "createdAt"
             FROM agent_chat_turns
             WHERE recipient = $1 AND conversation_id = $2 AND id = $3`,
            [owner, conversation, turn.id],
          )
          return existing ?? turn
        }
        return { ...turn, createdAt: saved.createdAt }
      }
      const scope = key(owner, conversation)
      if (!memory.has(scope) && memory.size >= 200) {
        const first = memory.keys().next()
        if (!first.done) memory.delete(first.value)
      }
      memory.set(scope, [...(memory.get(scope) ?? []), turn].slice(-historyLimit))
      return turn
    },
    async readSummary(
      db: Pool | PoolClient | null,
      owner: string,
      conversation: string,
    ): Promise<ConversationSummaryRecord | null> {
      if (!db) return summaryMemory.get(key(owner, conversation)) ?? null
      try {
        const {
          rows: [row],
        } = await db.query<ConversationSummaryRecord>(
          `SELECT summary, covered_count AS "coveredCount", last_turn_id AS "lastTurnId"
           FROM agent_conversation_summaries
           WHERE recipient = $1 AND conversation_id = $2 LIMIT 1`,
          [owner, conversation],
        )
        return row ?? null
      } catch (error) {
        const pgError = error as { code?: string }
        if (pgError?.code === '42P01') return null
        throw error
      }
    },
    async writeSummary(
      db: Pool | PoolClient | null,
      owner: string,
      conversation: string,
      record: ConversationSummaryRecord,
    ) {
      const cleanSummary = String(record.summary ?? '')
        .trim()
        .slice(0, 600)
      if (!cleanSummary) return
      const payload: ConversationSummaryRecord = {
        summary: cleanSummary,
        coveredCount: Math.max(0, Math.trunc(record.coveredCount)),
        lastTurnId: record.lastTurnId ?? null,
      }
      if (!db) {
        const scope = key(owner, conversation)
        if (!summaryMemory.has(scope) && summaryMemory.size >= 200) {
          const first = summaryMemory.keys().next()
          if (!first.done) summaryMemory.delete(first.value)
        }
        summaryMemory.set(scope, payload)
        return
      }
      try {
        await db.query(
          `INSERT INTO agent_conversation_summaries (recipient, conversation_id, summary, covered_count, last_turn_id, updated_at)
           VALUES ($1, $2, $3, $4, $5, now())
           ON CONFLICT (recipient, conversation_id) DO UPDATE SET
             summary = EXCLUDED.summary,
             covered_count = EXCLUDED.covered_count,
             last_turn_id = EXCLUDED.last_turn_id,
             updated_at = now()`,
          [owner, conversation, payload.summary, payload.coveredCount, payload.lastTurnId],
        )
      } catch (error) {
        const pgError = error as { code?: string }
        if (pgError?.code === '42P01') return
        throw error
      }
    },
    async clearSummary(db: Pool | PoolClient | null, owner: string, conversation: string) {
      if (!db) {
        summaryMemory.delete(key(owner, conversation))
        return
      }
      try {
        await db.query(
          'DELETE FROM agent_conversation_summaries WHERE recipient = $1 AND conversation_id = $2',
          [owner, conversation],
        )
      } catch (error) {
        const pgError = error as { code?: string }
        if (pgError?.code === '42P01') return
        throw error
      }
    },
    async deleteConversation(db: Pool | PoolClient | null, owner: string, conversation: string) {
      if (!db) {
        memory.delete(key(owner, conversation))
        summaryMemory.delete(key(owner, conversation))
        return
      }
      await db.query('DELETE FROM agent_chat_turns WHERE recipient = $1 AND conversation_id = $2', [
        owner,
        conversation,
      ])
      try {
        await db.query(
          'DELETE FROM agent_conversation_summaries WHERE recipient = $1 AND conversation_id = $2',
          [owner, conversation],
        )
      } catch (error) {
        const pgError = error as { code?: string }
        if (pgError?.code !== '42P01') throw error
      }
    },
  }
}
