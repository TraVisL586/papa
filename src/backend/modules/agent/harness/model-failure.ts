import { APICallError, RetryError } from 'ai'

export function providerStatus(error: unknown) {
  const failure = RetryError.isInstance(error) ? error.lastError : error
  return APICallError.isInstance(failure) ? failure.statusCode : undefined
}

export function isModelOverloaded(error: unknown) {
  const status = providerStatus(error)
  return status === 503 || status === 429
}
