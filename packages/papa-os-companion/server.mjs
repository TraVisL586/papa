import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import {
  captureWindowsUiaSnapshot,
  closeUiaHost,
  getActiveWindow,
  listOsNotifications,
  listVisibleWindows,
  openSafeTarget,
  readClipboardText,
  sendDesktopNotification,
  writeClipboardText,
} from './windows-uia.mjs'

const TOOLS = [
  {
    name: 'os_get_active_window',
    title: 'Active Desktop Window',
    description:
      'Inspect the currently focused desktop window title, process name, PID, and screen bounds.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'os_get_ui_tree',
    title: 'Accessibility UI Tree',
    description:
      'Read the bounded native OS Accessibility Tree (Windows UI Automation) of the foreground window. Password fields are automatically redacted.',
    inputSchema: {
      type: 'object',
      properties: {
        maxDepth: { type: 'integer', minimum: 1, maximum: 6, default: 4 },
        maxNodes: { type: 'integer', minimum: 10, maximum: 150, default: 80 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'os_list_windows',
    title: 'List Open Windows',
    description: 'List visible desktop application windows with their process names and titles.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'os_list_notifications',
    title: 'Read Filtered OS Notifications (L0)',
    description:
      'Read recent Windows 11 toast notifications via WinRT UserNotificationListener with strict on-device appAllowlist/groupKeywords filtering and automatic OTP/token redaction. Never touches Zalo Web sessions.',
    inputSchema: {
      type: 'object',
      properties: {
        appAllowlist: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional lowercase app name substrings to allow (e.g. ["zalo","messenger"]).',
        },
        groupKeywords: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional group/subject keywords filter applied on-device before returning.',
        },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'os_read_clipboard',
    title: 'Read Clipboard Text',
    description: 'Read plain text currently stored in the OS clipboard (truncated to 4000 chars).',
    inputSchema: {
      type: 'object',
      properties: {
        maxChars: { type: 'integer', minimum: 100, maximum: 8000, default: 4000 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'os_write_clipboard',
    title: 'Write Clipboard Draft',
    description: 'Copy prepared text (such as a Zalo/email draft) into the OS clipboard.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 8000 },
      },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'os_send_notification',
    title: 'Desktop Notification',
    description: 'Show a concise native desktop notification.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 120 },
        body: { type: 'string', minLength: 1, maxLength: 320 },
      },
      required: ['title', 'body'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'os_open_target',
    title: 'Open External HTTPS URL (L3)',
    description:
      'Open an https:// link in the default browser. Classified as L3 Hard-Locked and always requires user HITL confirmation.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', minLength: 8, maxLength: 1000 },
      },
      required: ['url'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  },
]

const server = new Server(
  { name: 'papa-os-companion', version: '2.0.0' },
  { capabilities: { tools: {} } },
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }))

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name
  const args = request.params.arguments ?? {}

  try {
    let payload
    if (name === 'os_get_active_window') {
      payload = await getActiveWindow()
    } else if (name === 'os_get_ui_tree') {
      payload = await captureWindowsUiaSnapshot({
        maxDepth: Number(args.maxDepth ?? 4),
        maxNodes: Number(args.maxNodes ?? 80),
      })
    } else if (name === 'os_list_windows') {
      payload = await listVisibleWindows(Number(args.limit ?? 20))
    } else if (name === 'os_list_notifications') {
      payload = await listOsNotifications({
        appAllowlist: Array.isArray(args.appAllowlist) ? args.appAllowlist : [],
        groupKeywords: Array.isArray(args.groupKeywords) ? args.groupKeywords : [],
        limit: Number(args.limit ?? 20),
      })
    } else if (name === 'os_read_clipboard') {
      payload = await readClipboardText(Number(args.maxChars ?? 4000))
    } else if (name === 'os_write_clipboard') {
      payload = await writeClipboardText(String(args.text ?? ''))
    } else if (name === 'os_send_notification') {
      payload = await sendDesktopNotification(String(args.title ?? 'PAPA'), String(args.body ?? ''))
    } else if (name === 'os_open_target') {
      payload = await openSafeTarget(String(args.url ?? ''))
    } else {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: `Unknown tool: ${name}` }) }],
      }
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
    }
  } catch (err) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify({ error: err instanceof Error ? err.message : 'OS tool failed' }),
        },
      ],
    }
  }
})

const transport = new StdioServerTransport()
const shutdown = () => {
  void closeUiaHost().finally(() => process.exit(0))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
await server.connect(transport)
