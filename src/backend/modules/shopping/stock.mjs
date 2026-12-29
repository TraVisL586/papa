import { abbyWatchEnabled, localStockDemoEnabled } from '../../platform/demo-mode.ts'
import { getInventory, normalize } from './abby.mjs'

function toBranchStock(quantity) {
  return {
    available: quantity === null ? null : quantity > 0,
    quantity,
    label: quantity === null ? 'Chưa rõ tồn' : quantity + ' gói',
  }
}

export function createStockSource(simulatedProducts = [], options = {}) {
  const {
    demoMode = false,
    pool = null,
    isDemoRecipient = null,
  } = Array.isArray(simulatedProducts) ? options : (simulatedProducts ?? {})
  const localTesting = localStockDemoEnabled()
  const testing = localTesting || demoMode
  const canWatchTest = testing
  const canWatchAbby = abbyWatchEnabled()

  const fixtures = new Map()
  const simulatedList = Array.isArray(simulatedProducts) ? simulatedProducts : []
  const simulatedIds = new Set(simulatedList.map((product) => product.id))
  const hasSimulated = simulatedIds.size > 0
  const isSimulated = (product) => !hasSimulated || simulatedIds.has(product.id)
  const fixtureKey = (row) => JSON.stringify([row.id, row.branch])

  async function readFixtures(recipient, db = pool) {
    if (!db) return [...(fixtures.get(recipient)?.entries.values() ?? [])]
    const { rows } = await db.query(
      'SELECT product_id AS id, branch, quantity FROM shopping_stock_fixtures WHERE recipient = $1',
      [recipient],
    )
    return rows
  }

  async function sourceFor(recipient) {
    if (localTesting) return 'test'
    if (!demoMode) return 'abby'
    if (typeof isDemoRecipient === 'function')
      return (await isDemoRecipient(recipient)) ? 'test' : 'abby'
    return 'test'
  }

  return {
    localTesting,
    canWatchTest,
    canWatchAbby,
    name: testing ? 'test' : 'abby',
    sourceFor,
    canWatchProduct: (product, source) =>
      (source ? source !== 'test' : !testing) || isSimulated(product),
    scenario(recipient) {
      return fixtures.get(recipient)?.scenarioId ?? null
    },
    clearScenario(recipient) {
      fixtures.delete(recipient)
    },
    readFixtures,
    async setFixtures(recipient, rows, scenarioId = null, { captureChanges = false } = {}) {
      let before
      if (pool) {
        const client = await pool.connect()
        try {
          await client.query('BEGIN')
          await client.query(
            "SELECT pg_advisory_xact_lock(hashtextextended('shopping-stock:' || $1::text, 0))",
            [recipient],
          )
          if (captureChanges) before = await readFixtures(recipient, client)
          if (scenarioId) {
            await client.query('DELETE FROM shopping_stock_fixtures WHERE recipient = $1', [
              recipient,
            ])
          }
          for (const row of rows) {
            await client.query(
              `INSERT INTO shopping_stock_fixtures (recipient, product_id, branch, quantity, updated_at)
               VALUES ($1, $2, $3, $4, now())
               ON CONFLICT (recipient, product_id, branch)
               DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = now()`,
              [recipient, row.id, row.branch, row.quantity],
            )
          }
          await client.query('COMMIT')
        } catch (error) {
          await client.query('ROLLBACK').catch(() => {})
          throw error
        } finally {
          client.release()
        }
      } else if (captureChanges) {
        before = [...(fixtures.get(recipient)?.entries.values() ?? [])]
      }
      const previous = fixtures.get(recipient)
      const entries = scenarioId ? new Map() : (previous?.entries ?? new Map())
      for (const row of rows) entries.set(fixtureKey(row), row)
      fixtures.set(recipient, {
        entries,
        scenarioId: captureChanges ? (previous?.scenarioId ?? null) : scenarioId,
      })
      if (before) {
        const quantities = new Map(before.map((row) => [fixtureKey(row), row.quantity]))
        return rows.map((row) => ({
          ...row,
          previousQuantity: quantities.get(fixtureKey(row)) ?? null,
        }))
      }
    },
    async set(recipient, branch, id, quantity) {
      if (pool) {
        await pool.query(
          `INSERT INTO shopping_stock_fixtures (recipient, product_id, branch, quantity, updated_at)
           VALUES ($1, $2, $3, $4, now())
           ON CONFLICT (recipient, product_id, branch)
           DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = now()`,
          [recipient, id, branch, quantity],
        )
        return
      }
      if (!fixtures.has(recipient))
        fixtures.set(recipient, { entries: new Map(), scenarioId: null })
      const slot = fixtures.get(recipient)
      slot.scenarioId = null
      slot.entries.set(JSON.stringify([id, branch]), { id, branch, quantity })
    },
    async read(recipient, products, { fresh = false, source, watch = false } = {}) {
      const effectiveSource = source ?? (await sourceFor(recipient))
      if (effectiveSource !== 'test') {
        const entries = await Promise.all(
          products.map(async (product) => {
            const meta = { source: 'abby' }
            try {
              return [product.id, { ...(await getInventory(product, { fresh })), ...meta }]
            } catch {
              return [product.id, { ...meta, branches: {}, updatedAt: null, sourceError: true }]
            }
          }),
        )
        return new Map(entries)
      }
      if (!products.length) return new Map()
      const nonSimulated = []
      const simulated = []
      for (const product of products) {
        if (isSimulated(product)) simulated.push(product)
        else nonSimulated.push(product)
      }
      const result = new Map()
      if (nonSimulated.length) {
        await Promise.all(
          nonSimulated.map(async (product) => {
            const meta = { source: 'abby', watchAvailable: false }
            if (watch) {
              result.set(product.id, { ...meta, branches: {}, updatedAt: null })
              return
            }
            try {
              result.set(product.id, { ...(await getInventory(product, { fresh })), ...meta })
            } catch {
              result.set(product.id, { ...meta, branches: {}, updatedAt: null, sourceError: true })
            }
          }),
        )
      }
      if (!simulated.length) return result
      const updatedAt = new Date().toISOString()
      if (pool) {
        const productIds = [...new Set(simulated.map((product) => product.id))]
        const { rows } = await pool.query(
          `SELECT product_id, branch, quantity
           FROM shopping_stock_fixtures
           WHERE recipient = $1 AND product_id = ANY($2::int[])`,
          [recipient, productIds],
        )
        const byProduct = new Map()
        for (const row of rows) {
          let branches = byProduct.get(row.product_id)
          if (!branches) {
            branches = {}
            byProduct.set(row.product_id, branches)
          }
          branches[normalize('Abby ' + row.branch)] = toBranchStock(row.quantity)
        }
        for (const product of simulated) {
          result.set(product.id, {
            source: 'test',
            updatedAt,
            branches: byProduct.get(product.id) ?? {},
          })
        }
        return result
      }
      const stored = fixtures.get(recipient)?.entries
      for (const product of simulated) {
        const branches = {}
        for (const row of stored?.values() ?? []) {
          if (row.id !== product.id) continue
          branches[normalize('Abby ' + row.branch)] = toBranchStock(row.quantity)
        }
        result.set(product.id, { source: 'test', updatedAt, branches })
      }
      return result
    },
  }
}

export function branchStatus(items, inventories, branch) {
  const key = normalize('Abby ' + branch)
  const details = items.map((item) => {
    const source = inventories.get(item.id)
    const row = source?.branches[key]
    const age = Date.now() - Date.parse(source?.updatedAt)
    const fresh = Number.isFinite(age) && age >= -300_000 && age <= 48 * 60 * 60_000
    const enough =
      row?.available === true &&
      (row.quantity === null ? item.quantity === 1 : row.quantity >= item.quantity)
    const short =
      row?.available === false || (row?.quantity != null && row.quantity < item.quantity)
    const quantity = fresh ? (row?.quantity ?? null) : null
    return {
      id: item.id,
      sku: item.sku,
      name: item.name,
      branch,
      required: item.quantity,
      quantity,
      missing: quantity === null ? null : Math.max(0, item.quantity - quantity),
      outcome: !fresh ? 'unknown' : enough ? 'listed' : short ? 'short' : 'unknown',
      label: fresh
        ? (row?.label ?? 'Chưa có dữ liệu cho chi nhánh này')
        : 'Chưa có dữ liệu tồn đủ mới',
      sourceError: source === null || source?.sourceError === true,
      ...(source?.source && { source: source.source }),
      ...(source?.watchAvailable === false && { watchAvailable: false }),
      updatedAt: source?.updatedAt ?? null,
    }
  })
  const outcome = details.some((row) => row.outcome === 'short')
    ? 'short'
    : details.length > 0 && details.every((row) => row.outcome === 'listed')
      ? 'listed'
      : 'unknown'
  return { name: branch, outcome, details }
}

export async function readProductStock(
  products,
  { branch, readStock, source, defaultBranches = [] },
) {
  const inventories = await readStock(products, { fresh: true })
  const branchKey = (name) =>
    normalize(name)
      .replace(/^abby\s+/, '')
      .trim()
  return products.map((product) => {
    const published = Object.values(inventories.get(product.id)?.branches ?? {})
      .map((row) => row.name?.replace(/^abby\s+/i, ''))
      .filter(Boolean)
    const candidates = [...published, ...defaultBranches]
    const selected = branch
      ? [
          candidates.find((name) => branchKey(name) === branchKey(branch)) ??
            branch.replace(/^abby\s+/i, ''),
        ]
      : [...new Set(candidates)]
    const rows = selected.map((name) => {
      const [row] = branchStatus([{ ...product, quantity: 1 }], inventories, name).details
      return {
        ...row,
        source: row.source ?? source,
        updatedAt: row.outcome === 'unknown' ? null : row.updatedAt,
      }
    })
    return { ...product, ...(branch ? { checkedStock: rows[0] } : { branchChecks: rows }) }
  })
}
