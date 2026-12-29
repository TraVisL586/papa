import { readFile } from 'node:fs/promises'
import { parseEnv } from 'node:util'

const [connectionFile] = process.argv.slice(2)
if (!connectionFile) throw new Error('Cách dùng: pnpm start:local <connection.env>')

const { DATABASE_URL } = parseEnv(await readFile(connectionFile, 'utf8'))
if (!DATABASE_URL?.trim()) throw new Error('Thiếu DATABASE_URL trong file kết nối PostgreSQL dev.')

process.env.DATABASE_URL = DATABASE_URL
await import('../dist/backend/server.js')
