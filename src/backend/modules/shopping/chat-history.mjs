import { createHash, randomUUID } from 'node:crypto'

export const shoppingTurns = (view) =>
  (view.history ?? []).filter(
    (row) => !row.homeConversationId && (!row.historySource || row.historySource === 'shopping'),
  )

export function currentShoppingChat(session) {
  if (session.directChat) return session.directChat
  const turns = shoppingTurns(session.view)
  const first = turns.findIndex((turn) => turn.role === 'user')
  if (first < 0) return
  const message = turns[first].text
  const legacyId = createHash('sha256')
    .update(JSON.stringify([message, turns[first + 1]?.requestId]))
    .digest('hex')
  return { id: legacyId, title: message.slice(0, 60) }
}

export function recordShoppingChat(session, current, message) {
  session.directChat = {
    ...(current ?? { id: randomUUID(), title: message.slice(0, 60) }),
    updatedAt: new Date().toISOString(),
  }
}

export function archiveShoppingChat(session) {
  const current = currentShoppingChat(session)
  if (!current) return
  session.archivedChats = [
    {
      ...current,
      updatedAt: current.updatedAt ?? new Date().toISOString(),
      turns: shoppingTurns(session.view).map(({ role, text }) => ({ role, text })),
    },
    ...(session.archivedChats ?? []),
  ].slice(0, 29)
  delete session.directChat
}

export function listShoppingChats(session) {
  return [currentShoppingChat(session), ...(session.archivedChats ?? [])]
    .filter(Boolean)
    .map(({ id, title, updatedAt }) => ({
      id: 'shopping:' + id,
      title,
      updatedAt,
      mode: 'shopping',
    }))
}
