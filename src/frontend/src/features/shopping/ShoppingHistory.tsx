import { useEffect, useState, type ReactNode } from 'react'
import { ModeLabel } from '../home/ChatModes'
import { AssistantAnswer } from '../../shared/ui/AssistantAnswer'

type SavedChat =
  | { active: true }
  | { active: false; title: string; turns: { role: 'user' | 'assistant'; text: string }[] }

export function ShoppingHistory({ id, activeChat }: { id: string; activeChat: ReactNode }) {
  const [chat, setChat] = useState<SavedChat | null>()
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch('/api/shopping/conversations/' + encodeURIComponent(id), {
          signal: controller.signal,
        })
        if (!response.ok) throw new Error()
        const saved = await response.json()
        if (!controller.signal.aborted) setChat(saved)
      } catch {
        if (!controller.signal.aborted) setChat(null)
      }
    }
    void load()
    return () => controller.abort()
  }, [id])
  if (chat?.active) return activeChat
  return (
    <main className="narrow shopping-history">
      <a className="case-back" href="/">
        ← Về Trợ lý
      </a>
      {chat === undefined ? (
        <p role="status">Đang tải chat Mua sắm…</p>
      ) : chat === null ? (
        <p role="alert">Mình chưa mở được chat Mua sắm này.</p>
      ) : (
        <>
          <h1>{chat.title}</h1>
          <ModeLabel mode="shopping" />
          <p>
            Đây là bản lưu của cuộc trò chuyện. <a href="/mua-sam">Mở chat và giỏ hiện tại</a>
          </p>
          <section className="turns" aria-label="Nội dung chat Mua sắm">
            {chat.turns.map(({ role, text }, index) => (
              <div className={role === 'user' ? 'turn user' : 'turn assistant'} key={index}>
                {role === 'user' ? <p>{text}</p> : <AssistantAnswer text={text} />}
              </div>
            ))}
          </section>
        </>
      )}
    </main>
  )
}
