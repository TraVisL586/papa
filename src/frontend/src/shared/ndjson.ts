export async function readNdjson<T>(
  response: Response,
  onEvent: (event: any) => T | undefined,
): Promise<T> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Response body is unavailable')
  const decoder = new TextDecoder()
  let remainder = ''
  let result: T | undefined
  let finished = false
  try {
    for (;;) {
      const { value, done } = await reader.read()
      const chunk = done ? decoder.decode() : decoder.decode(value, { stream: true })
      const lines = (remainder + chunk).split('\n')
      remainder = done ? '' : (lines.pop() ?? '')
      for (const line of lines) {
        if (!line.trim()) continue
        const next = onEvent(JSON.parse(line))
        if (next !== undefined && result === undefined) result = next
      }
      if (done) {
        finished = true
        if (result !== undefined) return result
        throw new Error('Stream ended before the result')
      }
    }
  } finally {
    if (!finished) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
