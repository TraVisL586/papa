import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import {
  ABBY_SHOPPING_TOOL_NAMES,
  ABBY_TOOL_NAMES,
  createAbbyMcpServer,
} from '../src/backend/modules/agent/mcp/abby.mjs'

const logger = { info() {}, warn() {} }
const product = { id: 7, sku: 'B12191', online: true, price: 75000 }
const offers = async () => [product]
let legacySchema
for (const extended of [false, true]) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'abby-registry-test', version: '1.0.0' })
  const server = createAbbyMcpServer(logger, undefined, offers, offers, { extended })
  try {
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    const { tools } = await client.listTools()
    assert.deepEqual(
      tools.map((tool) => tool.name),
      extended ? ABBY_SHOPPING_TOOL_NAMES : ABBY_TOOL_NAMES,
    )
    const sharedOffer = tools.find((tool) => tool.name === 'get_product_offers')
    if (extended) assert.deepEqual(sharedOffer.inputSchema, legacySchema)
    else legacySchema = sharedOffer.inputSchema
    const result = await client.callTool({ name: 'get_product_offers', arguments: { ids: [7, 7] } })
    assert.deepEqual(JSON.parse(result.content[0].text), [product])
    const stock = await client.callTool({ name: 'get_abby_branch_stock', arguments: { ids: [7] } })
    assert.equal(stock.isError, true)
  } finally {
    await client.close()
    await server.close()
  }
}
