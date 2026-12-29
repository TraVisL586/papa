import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL('.', import.meta.url))
const DEFAULT_LOCK_KEY = 'papa:schema_migrations'
const MIGRATION_FILENAME_RE = /^(\d{3,})_([a-z0-9_]+)\.sql$/
const NO_TRANSACTION_RE = /^--\s*no-transaction\b/m

function resolveConnection(options = {}) {
  if (options.connectionString) {
    return { connectionString: options.connectionString, source: 'custom' }
  }
  if (process.env.MIGRATION_DATABASE_URL) {
    return {
      connectionString: process.env.MIGRATION_DATABASE_URL,
      source: 'MIGRATION_DATABASE_URL',
    }
  }
  if (process.env.DATABASE_URL) {
    return { connectionString: process.env.DATABASE_URL, source: 'DATABASE_URL' }
  }
  throw new Error('MIGRATION_DATABASE_URL or DATABASE_URL is required to run SQL migrations.')
}

function normalizeSql(raw) {
  return raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
}

/**
 * Scan and validate ordered SQL migration files in a directory.
 */
export async function listMigrationFiles(migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  const entries = await readdir(migrationsDir, { withFileTypes: true })
  const sqlEntries = entries.filter(
    (entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.sql'),
  )

  const parsed = []
  for (const entry of sqlEntries) {
    const match = MIGRATION_FILENAME_RE.exec(entry.name)
    if (!match) {
      throw new Error(
        `Invalid migration filename "${entry.name}". Expected format: NNN_module_mo_ta.sql (lowercase letters, digits, underscores).`,
      )
    }
    const order = Number(match[1])
    const filePath = path.join(migrationsDir, entry.name)
    const raw = await readFile(filePath, 'utf8')
    const sql = normalizeSql(raw)
    if (sql.trim().length === 0) {
      throw new Error(`Migration file "${entry.name}" is empty.`)
    }
    const checksum = createHash('sha256').update(sql, 'utf8').digest('hex')
    parsed.push({
      version: entry.name,
      order,
      path: filePath,
      sql,
      checksum,
      transactional: !NO_TRANSACTION_RE.test(sql),
    })
  }

  parsed.sort((a, b) => a.order - b.order || a.version.localeCompare(b.version))

  const seenOrders = new Map()
  for (const file of parsed) {
    const existing = seenOrders.get(file.order)
    if (existing) {
      throw new Error(
        `Duplicate migration version prefix (${String(file.order).padStart(3, '0')}): "${existing}" and "${file.version}".`,
      )
    }
    seenOrders.set(file.order, file.version)
  }

  return parsed
}

async function readAppliedRows(client) {
  const {
    rows: [table],
  } = await client.query(`SELECT to_regclass('public.schema_migrations') AS name`)
  if (!table?.name) return []
  const { rows } = await client.query(
    'SELECT version, checksum, applied_at FROM schema_migrations ORDER BY version',
  )
  return rows
}

/**
 * Run pending SQL migrations (or inspect status with statusOnly: true) under a PostgreSQL advisory lock.
 */
export async function runMigrations(options = {}) {
  const migrationsDir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR
  const lockKey = options.lockKey ?? DEFAULT_LOCK_KEY
  const statusOnly = Boolean(options.statusOnly)
  const log = options.logger ?? console.log
  const { connectionString, source } = resolveConnection(options)
  const files = await listMigrationFiles(migrationsDir)

  const client = new pg.Client({ connectionString })
  await client.connect()
  let lockAcquired = false

  try {
    await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [lockKey])
    lockAcquired = true

    if (statusOnly) {
      const rows = await readAppliedRows(client)
      const appliedMap = new Map(rows.map((row) => [row.version, row]))
      const applied = []
      const pending = []

      for (const file of files) {
        const record = appliedMap.get(file.version)
        if (record) {
          applied.push({
            version: file.version,
            appliedAt: record.applied_at,
            checksumMatch: record.checksum === file.checksum,
          })
        } else {
          pending.push(file.version)
        }
      }

      log(
        `[migrate] status (${source}): ${applied.length} applied, ${pending.length} pending, ${files.length} total`,
      )
      for (const item of applied) {
        const suffix = item.checksumMatch ? '' : ' [CHECKSUM MISMATCH]'
        log(`  [applied] ${item.version}${suffix}`)
      }
      for (const version of pending) {
        log(`  [pending] ${version}`)
      }

      return { applied, pending, total: files.length, source }
    }

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `)

    const { rows } = await client.query('SELECT version, checksum FROM schema_migrations')
    const appliedMap = new Map(rows.map((row) => [row.version, row.checksum]))
    const applied = []
    const skipped = []

    for (const file of files) {
      const existingChecksum = appliedMap.get(file.version)
      if (existingChecksum !== undefined) {
        if (existingChecksum !== file.checksum) {
          throw new Error(
            `Checksum mismatch for already-applied migration "${file.version}". Do not modify applied migrations; create a new migration file instead.`,
          )
        }
        skipped.push(file.version)
        continue
      }

      if (file.transactional) {
        await client.query('BEGIN')
        try {
          await client.query(file.sql)
          await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [
            file.version,
            file.checksum,
          ])
          await client.query('COMMIT')
        } catch (error) {
          try {
            await client.query('ROLLBACK')
          } catch {
            // Preserve the original migration failure if rollback fails.
          }
          throw new Error(`Migration "${file.version}" failed: ${error.message}`, { cause: error })
        }
      } else {
        try {
          await client.query(file.sql)
          await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [
            file.version,
            file.checksum,
          ])
        } catch (error) {
          throw new Error(`Migration "${file.version}" failed: ${error.message}`, { cause: error })
        }
      }

      applied.push(file.version)
      log(`[migrate] applied ${file.version}`)
    }

    log(`[migrate] done (${source}): ${applied.length} applied, ${skipped.length} skipped`)
    return { applied, skipped, total: files.length, source }
  } finally {
    if (lockAcquired) {
      try {
        await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [lockKey])
      } catch {
        // Ignore unlock errors on a broken or closing connection.
      }
    }
    await client.end().catch(() => {})
  }
}

const isEntrypoint =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isEntrypoint) {
  const args = process.argv.slice(2)
  const unknownArgs = args.filter((arg) => arg !== '--status')
  if (unknownArgs.length > 0) {
    console.error(
      `Unknown argument(s): ${unknownArgs.join(', ')}. Usage: node migrations/migrate.mjs [--status]`,
    )
    process.exitCode = 1
  } else {
    try {
      await runMigrations({ statusOnly: args.includes('--status') })
    } catch (error) {
      console.error(`[migrate] error: ${error.message}`)
      process.exitCode = 1
    }
  }
}
