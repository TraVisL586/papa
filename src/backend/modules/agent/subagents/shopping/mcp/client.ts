import { createMCPClient } from '@ai-sdk/mcp'
import { z } from 'zod'
import type { Run } from '../context/shopping-context.ts'
import { localMcpTurns } from './localhost.mjs'
import { ABBY_SHOPPING_TOOL_NAMES, createAbbyMcpServer } from '../../../mcp/abby.mjs'
import { RECIPE_TOOL_NAME, createRecipeMcpServer } from './servers/recipe.mjs'
import { createRecipeSource } from '../../../../shopping/recipe-source.mjs'
import { MARKET_TOOL_NAME, createMarketMcpServer } from './servers/market.mjs'
import { createMarketSearch } from '../../../../shopping/market-search.mjs'

const shoppingSources = {
  recipe: {
    tools: [RECIPE_TOOL_NAME],
    open: (run: Run) =>
      createRecipeMcpServer(
        run.sources ??
          ((args: { query: string; url?: string }) =>
            createRecipeSource()({ query: args.query, url: args.url }, { signal: run.signal })),
      ),
  },
  abby: {
    tools: ABBY_SHOPPING_TOOL_NAMES,
    open: (run: Run) =>
      createAbbyMcpServer(run.app.log, run.readStock, run.catalog?.offers, run.catalog?.offers, {
        extended: true,
      }),
  },
  market: {
    tools: [MARKET_TOOL_NAME],
    open: (run: Run) =>
      createMarketMcpServer((args: Parameters<NonNullable<Run['marketSearch']>>[0]) =>
        (run.marketSearch ?? createMarketSearch())(args, run.signal),
      ),
  },
}

export async function withSourceTools<T>(
  run: Run,
  kind: keyof typeof shoppingSources,
  read: (
    tools: Awaited<ReturnType<Awaited<ReturnType<typeof createMCPClient>>['tools']>>,
  ) => Promise<T>,
): Promise<T> {
  const source = shoppingSources[kind]
  return localMcpTurns(run.app)(
    () => source.open(run),
    async ({ url, scope }: { url: string; scope: string }) => {
      run.signal.throwIfAborted()
      const client = await createMCPClient({
        transport: { type: 'http', url, headers: { 'x-papa-turn': scope } },
      })
      try {
        const available = await client.tools()
        return await read(
          Object.fromEntries(
            source.tools
              .filter((name) => Object.hasOwn(available, name))
              .map((name) => [name, available[name]]),
          ),
        )
      } finally {
        await client.close()
      }
    },
  )
}

export function readMcpResult(output: unknown) {
  const result = z
    .object({
      isError: z.boolean().optional(),
      content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
    })
    .parse(output)
  if (result.isError) throw new Error('MCP source unavailable')
  const text = result.content.find((row) => row.type === 'text')?.text
  if (!text) throw new Error('MCP response has no text')
  return JSON.parse(text)
}
