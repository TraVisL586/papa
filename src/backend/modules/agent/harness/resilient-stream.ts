import { simulateStreamingMiddleware, wrapLanguageModel } from 'ai'

type Model = Parameters<typeof wrapLanguageModel>[0]['model']
type StreamPart =
  Awaited<ReturnType<Model['doStream']>>['stream'] extends ReadableStream<infer Part> ? Part : never

// Only fall back before any model content reaches the agent, so tool calls cannot replay.
export function resilientStream(
  model: Model,
  firstEventMs = 10000,
  onFallback = () => {},
  fallbackTimeoutMs = 45000,
) {
  const buffered = wrapLanguageModel({ model, middleware: simulateStreamingMiddleware() })
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: 'v3',
      wrapStream: async ({ params }) => {
        const initial = new AbortController()
        const signal = params.abortSignal
          ? AbortSignal.any([params.abortSignal, initial.signal])
          : initial.signal
        const timer = setTimeout(
          () => initial.abort(new DOMException('No first model event', 'TimeoutError')),
          firstEventMs,
        )
        let reader: ReadableStreamDefaultReader<StreamPart> | undefined
        try {
          const result = await model.doStream({ ...params, abortSignal: signal })
          reader = result.stream.getReader()
          const prefix: StreamPart[] = []
          for (;;) {
            const part = await reader.read()
            if (part.done) break
            prefix.push(part.value)
            if (part.value.type !== 'stream-start' && part.value.type !== 'response-metadata') break
          }
          clearTimeout(timer)
          const source = reader
          return {
            ...result,
            stream: new ReadableStream({
              start(controller) {
                for (const part of prefix) controller.enqueue(part)
              },
              async pull(controller) {
                try {
                  const part = await source.read()
                  if (part.done) {
                    source.releaseLock()
                    controller.close()
                  } else controller.enqueue(part.value)
                } catch (error) {
                  source.releaseLock()
                  controller.error(error)
                }
              },
              async cancel(reason) {
                initial.abort(reason)
                await source.cancel(reason).catch(() => {})
                source.releaseLock()
              },
            }),
          }
        } catch (error) {
          clearTimeout(timer)
          if (reader) {
            await reader.cancel().catch(() => {})
            reader.releaseLock()
          }
          if (!initial.signal.aborted || params.abortSignal?.aborted) throw error
          onFallback()
          // Bound the compatibility buffered call with a fresh timeout combined with caller cancellation.
          const fallbackDeadline = AbortSignal.timeout(fallbackTimeoutMs)
          const fallbackSignal = params.abortSignal
            ? AbortSignal.any([params.abortSignal, fallbackDeadline])
            : fallbackDeadline
          // The SDK preserves tool calls, signatures and usage in this compatibility stream.
          return buffered.doStream({ ...params, abortSignal: fallbackSignal })
        }
      },
    },
  })
}
