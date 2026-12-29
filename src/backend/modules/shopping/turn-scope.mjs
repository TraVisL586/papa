const scopes = new WeakMap()

export async function runShoppingInHomeScope(app, requestId, scope, run) {
  let pending = scopes.get(app)
  if (!pending) {
    pending = new Map()
    scopes.set(app, pending)
  }
  const key = JSON.stringify([scope.ownerId, requestId])
  pending.set(key, scope)
  try {
    return await run()
  } finally {
    if (pending.get(key) === scope) pending.delete(key)
  }
}

export function readShoppingHomeScope(app, ownerId, requestId) {
  return scopes.get(app)?.get(JSON.stringify([ownerId, requestId]))
}
