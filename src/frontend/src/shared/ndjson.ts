export async function readNdjson<T>(
  response: Response,
  onEvent: (event: unknown) => T | undefined,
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
        const trimmed = line.trim()
        if (!trimmed) continue
        let parsed: unknown
        try {
          parsed = JSON.parse(trimmed)
        } catch {
          throw new Error('Dữ liệu luồng phản hồi không hợp lệ.')
        }
        const next = onEvent(parsed)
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
