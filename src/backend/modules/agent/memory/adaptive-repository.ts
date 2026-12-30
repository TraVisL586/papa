import type { Pool, PoolClient } from 'pg'
import { transaction } from '../../../platform/transaction.mjs'
import { allowMemory, memoryGrant } from '../../../platform/auth/privacy.ts'
import type { PreferenceObservation, WritePreference } from '../adaptive/tools/memory-tool.ts'
import type { PrivateSkillStore } from '../adaptive/tools/skill-manage-tool.ts'
import type { TaskMemoryEvidence, TaskMemoryField } from '../adaptive/task-memory.ts'

type Skill = { version: number; instructions: string }
type Preference = { version: number; value: string; evidenceIds: string[] }
const field = 'shopping.branch'
const domain = 'shopping'

export type TaskMemoryRecord = {
  field: TaskMemoryField
  version: number
  value: string
  evidence: TaskMemoryEvidence
  createdAt: string
}

export type LearnedPreferenceView = {
  id: string
  field: string
  group: 'shopping' | 'personal' | 'workshop' | 'study' | 'finance'
  label: string
  value: string
  version: number
  evidenceQuote: string | null
  source: 'conversation' | 'adaptive_choice'
  updatedAt: string
}

const fieldMetadata: Record<
  string,
  { group: 'shopping' | 'personal' | 'workshop' | 'study' | 'finance'; label: string }
> = {
  'shopping.allergy_diet': { group: 'shopping', label: 'Dị ứng & kiêng khem' },
  'shopping.taste': { group: 'shopping', label: 'Khẩu vị' },
  'shopping.equipment': { group: 'shopping', label: 'Dụng cụ sẵn có' },
  'shopping.branch': { group: 'shopping', label: 'Chi nhánh Abby quen' },
  'personal.transport': { group: 'personal', label: 'Phương tiện ưu tiên' },
  'personal.origin': { group: 'personal', label: 'Điểm xuất phát quen' },
  'personal.communication_style': { group: 'personal', label: 'Phong cách phản hồi ưa thích' },
  'personal.routine': { group: 'personal', label: 'Thói quen / lịch sinh hoạt' },
  'study.focus_hours': { group: 'study', label: 'Khung giờ học tập ưa thích' },
  'study.courses': { group: 'study', label: 'Môn học đang theo dõi' },
  'finance.savings_goal': { group: 'finance', label: 'Mục tiêu tiết kiệm / ngân sách' },
  'workshop.interests': { group: 'workshop', label: 'Chủ đề sự kiện yêu thích' },
  'workshop.schedule': { group: 'workshop', label: 'Khung giờ hay rảnh' },
  'workshop.budget': { group: 'workshop', label: 'Ngân sách sự kiện' },
}

export function createAdaptiveRepository(pool: Pool | null, requireAccount = false) {
  const memoryTaskStore = new Map<string, TaskMemoryRecord[]>()

  function isMemoryEnabled(
    owner: string,
    db: Pool | PoolClient | null = pool,
    lock = false,
    grant?: string,
  ) {
    return db && typeof db.query === 'function'
      ? allowMemory(db, owner, requireAccount, lock, grant)
      : Promise.resolve(!requireAccount)
  }

  function readMemoryGrant(owner: string, db: Pool | PoolClient | null = pool, lock = false) {
    return db && typeof db.query === 'function'
      ? memoryGrant(db, owner, requireAccount, lock)
      : Promise.resolve(requireAccount ? null : 'guest')
  }

  async function readPreference(owner: string, db: Pool | PoolClient | null = pool) {
    if (!db || !(await isMemoryEnabled(owner, db))) return undefined
    const {
      rows: [current],
    } = await db.query<Preference>(
      `SELECT version, value, evidence_ids AS "evidenceIds" FROM agent_adaptive_preferences
       WHERE owner_id = $1 AND field = $2 ORDER BY version DESC LIMIT 1`,
      [owner, field],
    )
    return current
  }

  async function readSkill(owner: string, id: string, db: Pool | PoolClient | null = pool) {
    if (!db || !(await isMemoryEnabled(owner, db))) return null
    const {
      rows: [current],
    } = await db.query<Skill>(
      `SELECT version, instructions FROM agent_private_skills
       WHERE owner_id = $1 AND domain = $2 ORDER BY version DESC LIMIT 1`,
      [owner, id],
    )
    return current ?? null
  }

  async function listPrivateSkills(
    owner: string,
    db: Pool | PoolClient | null = pool,
  ): Promise<Array<{ domain: string; version: number; instructions: string }>> {
    if (!db || !(await isMemoryEnabled(owner, db))) return []
    try {
      const { rows } = await db.query<{
        domain: string
        version: number
        instructions: string
      }>(
        `SELECT DISTINCT ON (domain) domain, version, instructions
         FROM agent_private_skills
         WHERE owner_id = $1
         ORDER BY domain, version DESC`,
        [owner],
      )
      return rows
    } catch (error) {
      const pgError = error as { code?: string }
      if (pgError?.code === '42P01') return []
      throw error
    }
  }

  async function withOwnerLock(
    owner: string,
    action: (client: PoolClient) => Promise<{ saved: boolean }>,
    grant?: string,
  ) {
    if (!pool) return { saved: false }
    return transaction(pool, async (client: PoolClient) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 46))', [owner])
      if (!(await isMemoryEnabled(owner, client, true, grant))) return { saved: false }
      return action(client)
    })
  }

  const writeSkill = (input: Parameters<PrivateSkillStore['write']>[0], grant?: string) =>
    withOwnerLock(
      input.ownerId,
      async (client) => {
        if (!['shopping', 'finance'].includes(input.id)) return { saved: false }
        if (input.id === 'finance') {
          if (!input.financeBasis) return { saved: false }
          const { rows } = await client.query(
            `SELECT 1 FROM finance_repayment_decisions d
        JOIN finance_repayment_cases c ON c.id=d.case_id
        WHERE c.recipient=$1 AND d.case_id=$2 AND d.revision=$3`,
            [input.ownerId, input.financeBasis.caseId, input.financeBasis.revision],
          )
          if (!rows.length) return { saved: false }
        }
        const current = await readSkill(input.ownerId, input.id, client)
        if (
          (current?.version ?? 0) !== input.expectedVersion ||
          current?.instructions === input.instructions
        )
          return { saved: false }
        const result = await client.query(
          `INSERT INTO agent_private_skills
      (owner_id, domain, version, instructions, review_id, basis_case_id, basis_revision)
      VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
          [
            input.ownerId,
            input.id,
            input.expectedVersion + 1,
            input.instructions,
            input.turnId,
            input.id === 'finance' ? input.financeBasis?.caseId : null,
            input.id === 'finance' ? input.financeBasis?.revision : null,
          ],
        )
        return { saved: result.rowCount === 1 }
      },
      grant,
    )

  async function writeTaskMemory(
    input: {
      ownerId: string
      field: TaskMemoryField
      value: string
      evidence: TaskMemoryEvidence
    },
    grant?: string,
  ): Promise<{ saved: boolean; version: number }> {
    const cleanValue = input.value.trim().slice(0, 160)
    if (!cleanValue) return { saved: false, version: 0 }
    if (!pool) {
      if (requireAccount) return { saved: false, version: 0 }
      const key = `${input.ownerId}:${input.field}`
      const existing = memoryTaskStore.get(key) ?? []
      const latest = existing.at(-1)
      if (latest && latest.value.toLocaleLowerCase() === cleanValue.toLocaleLowerCase()) {
        return { saved: false, version: latest.version }
      }
      const nextVersion = (latest?.version ?? 0) + 1
      const record: TaskMemoryRecord = {
        field: input.field,
        version: nextVersion,
        value: cleanValue,
        evidence: input.evidence,
        createdAt: new Date().toISOString(),
      }
      memoryTaskStore.set(key, [...existing, record])
      return { saved: true, version: nextVersion }
    }
    try {
      return await transaction(pool, async (client: PoolClient) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 47))', [
          input.ownerId,
        ])
        if (!(await isMemoryEnabled(input.ownerId, client, true, grant)))
          return { saved: false, version: 0 }
        const {
          rows: [latest],
        } = await client.query<{ version: number; value: string; deleted_at: Date | null }>(
          `SELECT version, value, deleted_at FROM agent_conversational_memories
           WHERE owner_id = $1 AND field = $2 ORDER BY version DESC LIMIT 1`,
          [input.ownerId, input.field],
        )
        if (
          latest &&
          !latest.deleted_at &&
          latest.value.toLocaleLowerCase() === cleanValue.toLocaleLowerCase()
        ) {
          return { saved: false, version: latest.version }
        }
        const nextVersion = (latest?.version ?? 0) + 1
        await client.query(
          `INSERT INTO agent_conversational_memories (owner_id, field, version, value, evidence)
           VALUES ($1, $2, $3, $4, $5)`,
          [input.ownerId, input.field, nextVersion, cleanValue, JSON.stringify(input.evidence)],
        )
        return { saved: true, version: nextVersion }
      })
    } catch (error) {
      const pgError = error as { code?: string }
      if (pgError?.code === '42P01') return { saved: false, version: 0 }
      throw error
    }
  }

  async function listLearnedPreferences(ownerId: string): Promise<LearnedPreferenceView[]> {
    const items: LearnedPreferenceView[] = []
    if (!(await isMemoryEnabled(ownerId))) return items
    if (!pool) {
      for (const [key, records] of memoryTaskStore.entries()) {
        if (!key.startsWith(ownerId + ':')) continue
        const latest = records.at(-1)
        if (!latest) continue
        const meta = fieldMetadata[latest.field]
        if (!meta) continue
        items.push({
          id: `${latest.field}:v${latest.version}`,
          field: latest.field,
          group: meta.group,
          label: meta.label,
          value: latest.value,
          version: latest.version,
          evidenceQuote: latest.evidence?.quote ?? null,
          source: 'conversation',
          updatedAt: latest.createdAt,
        })
      }
      return items
    }

    const empty = { rows: [] }
    const [convRes, adaptiveRes] = await Promise.all([
      pool
        .query<{
          field: TaskMemoryField
          version: number
          value: string
          evidence: TaskMemoryEvidence
          deleted_at: Date | null
          created_at: Date
        }>(
          `SELECT DISTINCT ON (field) field, version, value, evidence, deleted_at, created_at
         FROM agent_conversational_memories
         WHERE owner_id = $1
         ORDER BY field, version DESC`,
          [ownerId],
        )
        .catch((error: unknown) => {
          const pgError = error as { code?: string }
          if (pgError?.code === '42P01') return empty
          throw error
        }),
      pool
        .query<{ field: string; version: number; value: string; updated_at: Date | null }>(
          `SELECT DISTINCT ON (p.field)
             p.field,
             p.version,
             p.value,
             (SELECT max(e.recorded_at)
              FROM agent_adaptive_evidence e
              WHERE e.owner_id = p.owner_id AND e.id = ANY(p.evidence_ids)) AS updated_at
           FROM agent_adaptive_preferences p
           WHERE p.owner_id = $1
           ORDER BY p.field, p.version DESC`,
          [ownerId],
        )
        .catch((error: unknown) => {
          const pgError = error as { code?: string }
          if (pgError?.code === '42P01') return empty
          throw error
        }),
    ])

    const seenFields = new Set<string>()
    for (const row of convRes.rows) {
      if (row.deleted_at) continue
      const meta = fieldMetadata[row.field]
      if (!meta) continue
      seenFields.add(row.field)
      items.push({
        id: `${row.field}:v${row.version}`,
        field: row.field,
        group: meta.group,
        label: meta.label,
        value: row.value,
        version: row.version,
        evidenceQuote: typeof row.evidence?.quote === 'string' ? row.evidence.quote : null,
        source: 'conversation',
        updatedAt:
          row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      })
    }
    for (const row of adaptiveRes.rows) {
      if (seenFields.has(row.field)) continue
      const meta = fieldMetadata[row.field]
      if (!meta) continue
      items.push({
        id: `${row.field}:v${row.version}`,
        field: row.field,
        group: meta.group,
        label: meta.label,
        value: row.value,
        version: row.version,
        evidenceQuote: 'Học từ 2 lần xác nhận chi nhánh trong giỏ hàng',
        source: 'adaptive_choice',
        updatedAt:
          row.updated_at instanceof Date
            ? row.updated_at.toISOString()
            : typeof row.updated_at === 'string'
              ? row.updated_at
              : '1970-01-01T00:00:00.000Z',
      })
    }
    return items
  }

  async function deleteLearnedPreference(
    ownerId: string,
    targetField: string,
  ): Promise<{ deleted: boolean }> {
    if (!Object.hasOwn(fieldMetadata, targetField)) return { deleted: false }
    if (!pool) {
      const deleted = memoryTaskStore.delete(`${ownerId}:${targetField}`)
      return { deleted }
    }
    let deleted = false
    try {
      const res = await pool.query(
        `UPDATE agent_conversational_memories
         SET deleted_at = now()
         WHERE owner_id = $1 AND field = $2 AND deleted_at IS NULL`,
        [ownerId, targetField],
      )
      if ((res.rowCount ?? 0) > 0) deleted = true
    } catch (error) {
      const pgError = error as { code?: string }
      if (pgError?.code !== '42P01') throw error
    }
    if (targetField === 'shopping.branch') {
      try {
        const resPref = await pool.query(
          'DELETE FROM agent_adaptive_preferences WHERE owner_id = $1 AND field = $2',
          [ownerId, targetField],
        )
        await pool.query('DELETE FROM agent_adaptive_evidence WHERE owner_id = $1 AND field = $2', [
          ownerId,
          targetField,
        ])
        if ((resPref.rowCount ?? 0) > 0) deleted = true
      } catch (error) {
        const pgError = error as { code?: string }
        if (pgError?.code !== '42P01') throw error
      }
    }
    return { deleted }
  }

  return {
    isMemoryEnabled,
    readMemoryGrant,
    async recordBranch(db: PoolClient, owner: string, revision: number, branch: string) {
      if (!(await isMemoryEnabled(owner, db, true))) return
      await db.query(
        `INSERT INTO agent_adaptive_evidence (owner_id, field, value, cart_revision)
        VALUES ($1, $2, $3, $4) ON CONFLICT (owner_id, cart_revision) DO NOTHING`,
        [owner, field, branch, revision],
      )
    },
    async readEvidence(owner: string, before: string | Date) {
      if (!pool || !(await isMemoryEnabled(owner))) return []
      const { rows } = await pool.query<PreferenceObservation>(
        `SELECT id, field, value FROM agent_adaptive_evidence
        WHERE owner_id = $1 AND recorded_at <= $2 ORDER BY recorded_at DESC, id DESC LIMIT 16`,
        [owner, before],
      )
      return rows.reverse()
    },
    readPreference,
    writePreference(expectedVersion: number, grant?: string): WritePreference {
      return (input) =>
        withOwnerLock(
          input.ownerId,
          async (client) => {
            const ids = [...new Set(input.evidenceIds)]
            if (input.field !== field || ids.length < 2 || ids.length > 8) return { saved: false }
            const current = await readPreference(input.ownerId, client)
            if ((current?.version ?? 0) !== expectedVersion || current?.value === input.value)
              return { saved: false }
            const {
              rows: [basis],
            } = await client.query<{
              count: number
              newest: number | null
              previous: number | null
            }>(
              `
          SELECT count(*) FILTER (WHERE value = $3 AND id = ANY($4::uuid[]))::int AS count,
            max(cart_revision) FILTER (WHERE value = $3 AND id = ANY($4::uuid[])) AS newest,
            max(cart_revision) FILTER (WHERE id = ANY($5::uuid[])) AS previous
          FROM agent_adaptive_evidence WHERE owner_id = $1 AND field = $2 AND id = ANY($4::uuid[] || $5::uuid[])`,
              [input.ownerId, input.field, input.value, ids, current?.evidenceIds ?? []],
            )
            if (basis.count !== ids.length || (basis.newest ?? 0) <= (basis.previous ?? 0))
              return { saved: false }
            const result = await client.query(
              `INSERT INTO agent_adaptive_preferences
          (owner_id, field, version, value, evidence_ids, review_id)
          VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
              [input.ownerId, field, expectedVersion + 1, input.value, ids, input.turnId],
            )
            return { saved: result.rowCount === 1 }
          },
          grant,
        )
    },
    skills: { read: readSkill, write: writeSkill },
    skillsForGrant(grant: string): PrivateSkillStore {
      return { read: readSkill, write: (input) => writeSkill(input, grant) }
    },
    async financeEvidence(owner: string, caseId: string, revision: number) {
      if (!pool || !(await isMemoryEnabled(owner))) return []
      const { rows } = await pool.query<{ action: string }>(
        `SELECT d.action FROM finance_repayment_decisions d
        JOIN finance_repayment_cases c ON c.id=d.case_id
        WHERE c.recipient=$1 AND d.case_id=$2 AND d.revision=$3`,
        [owner, caseId, revision],
      )
      return rows.map(
        (row) =>
          'Người dùng đã xác nhận thao tác đối soát: ' +
          row.action +
          '. Chỉ cân nhắc cách trình bày/hỏi tiếp, không suy thành sở thích hay dữ kiện tài chính lâu dài.',
      )
    },
    financeSkills(caseId: string, revision: number, grant?: string): PrivateSkillStore {
      return {
        read: readSkill,
        write: (input) =>
          input.id === 'finance'
            ? writeSkill({ ...input, financeBasis: { caseId, revision } }, grant)
            : Promise.resolve({ saved: false }),
      }
    },
    async financeContext(owner: string) {
      const skill = await readSkill(owner, 'finance')
      return { privateSkill: skill?.instructions, skillVersion: skill?.version }
    },
    async restoreSkill(
      owner: string,
      id: string,
      version: number,
      expectedVersion: number,
      restoreId: string,
    ) {
      if (!pool) return { saved: false }
      const {
        rows: [prior],
      } = await pool.query<Skill & { basis_case_id: string; basis_revision: number }>(
        `SELECT instructions, basis_case_id, basis_revision FROM agent_private_skills
        WHERE owner_id = $1 AND domain = $2 AND version = $3`,
        [owner, id, version],
      )
      if (!prior) return { saved: false }
      return writeSkill({
        ownerId: owner,
        id,
        expectedVersion,
        instructions: prior.instructions,
        turnId: restoreId,
        ...(id === 'finance' && {
          financeBasis: { caseId: prior.basis_case_id, revision: prior.basis_revision },
        }),
      })
    },
    async shoppingContext(owner: string) {
      const [preference, skill, memories] = await Promise.all([
        readPreference(owner),
        readSkill(owner, domain),
        listLearnedPreferences(owner).catch(() => [] as LearnedPreferenceView[]),
      ])
      const convBranch = memories.find((m) => m.field === 'shopping.branch')?.value
      return { preferredBranch: preference?.value ?? convBranch, privateSkill: skill?.instructions }
    },
    async shoppingPreferences(owner: string) {
      const memories = await listLearnedPreferences(owner).catch(
        () => [] as LearnedPreferenceView[],
      )
      const splitItems = (field: string) => {
        const val = memories.find((m) => m.field === field)?.value
        if (!val) return undefined
        const list = [
          ...new Set(
            val
              .split(/[,;]/)
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        ].slice(0, 6)
        return list.length ? list : undefined
      }
      const allergies = splitItems('shopping.allergy_diet')
      const tastes = splitItems('shopping.taste')
      const equipment = splitItems('shopping.equipment')
      if (!allergies && !tastes && !equipment) return undefined
      return {
        ...(allergies ? { allergies } : {}),
        ...(tastes ? { tastes } : {}),
        ...(equipment ? { equipment } : {}),
      }
    },
    async shoppingPreference(owner: string, includeSummary = false) {
      if (!pool || !(await isMemoryEnabled(owner))) return undefined
      const {
        rows: [current],
      } = await pool.query<{
        shoppingBranch: string | null
        confirmedChoices: number | null
        preferenceVersion: number | null
        skillVersion: number | null
      }>(
        `
        SELECT latest.value AS "shoppingBranch", cardinality(latest.evidence_ids) AS "confirmedChoices",
          latest.version AS "preferenceVersion",
          CASE WHEN $4 THEN (SELECT version FROM agent_private_skills WHERE owner_id = $1 AND domain = $3
            ORDER BY version DESC LIMIT 1) END AS "skillVersion"
        FROM (VALUES (1)) AS anchor(id)
        LEFT JOIN LATERAL (SELECT value, evidence_ids, version FROM agent_adaptive_preferences
          WHERE owner_id = $1 AND field = $2 ORDER BY version DESC LIMIT 1) AS latest ON true`,
        [owner, field, domain, includeSummary],
      )
      return current
    },
    writeTaskMemory,
    listLearnedPreferences,
    deleteLearnedPreference,
    readSkill,
    listPrivateSkills,
  }
}
