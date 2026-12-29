import { readFile } from 'node:fs/promises'
import pg from 'pg'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('DATABASE_URL is required for the shopping migration.')
const sql = await readFile(
  new URL('../../../../migrations/002_shopping_watch_preparation.sql', import.meta.url),
  'utf8',
)
const client = new pg.Client({ connectionString: databaseUrl })
await client.connect()
try {
  await client.query(sql)
} finally {
  await client.end()
}
