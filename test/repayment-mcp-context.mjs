import assert from 'node:assert/strict'
import { createMCPClient } from '@ai-sdk/mcp'
import { startLocalMcp } from '../src/backend/modules/agent/mcp/localhost.mjs'
import { createRepaymentMcpServer } from '../src/backend/modules/agent/subagents/finance/mcp/repayment.mjs'
const context = {
  caseVersion: 1,
  facts: {
    reconciliation: {
      value: {
        matched: [{ label: 'Minh', memo: 'Trả phần ăn', reference: 'GROUP-1' }],
        receivedVnd: 150000,
      },
    },
  },
  recentMessages: [],
  missingFacts: [],
}
const host = await startLocalMcp(() =>
  createRepaymentMcpServer({ info() {}, warn() {} }, async () => context),
)
const client = await createMCPClient({ transport: { type: 'http', url: host.url } })
try {
  const tools = await client.tools()
  const result = await tools.get_repayment_context.execute({}, { toolCallId: 'read', messages: [] })
  assert.match(JSON.stringify(result), /GROUP-1/)
  assert.match(JSON.stringify(result), /Minh/)
  console.log(
    'PASS existing MCP tool still reads owned detailed context independently of the direct-answer endpoint',
  )
} finally {
  await client.close()
  await host.host.close()
}
