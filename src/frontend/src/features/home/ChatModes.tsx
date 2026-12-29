import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { Icon } from '../../shared/ui/Icon'
import './chat-modes.css'

export const chatModes = {
  personal: { label: 'Lịch cá nhân', icon: 'person', page: '/ca-nhan' },
  study: { label: 'Học tập (.ics)', icon: 'calendar', page: '/hoc-tap' },
  expenses: { label: 'Chi tiêu', icon: 'wallet', page: '/chi-tieu' },
  hub: { label: 'BYOK & MCP Hub', icon: 'settings', page: '/ket-noi' },
} as const

export type ChatMode = keyof typeof chatModes

const quickSpaces: ReadonlyArray<{
  group: string
  items: ReadonlyArray<{ mode: ChatMode; title: string; subtitle: string; page: string }>
}> = [
  {
    group: 'Không gian cá nhân',
    items: [
      {
        mode: 'personal',
        title: 'Lịch cá nhân',
        subtitle: 'Google Calendar & thời tiết',
        page: '/ca-nhan',
      },
      {
        mode: 'expenses',
        title: 'Chi tiêu & Hóa đơn',
        subtitle: 'Sổ thực tế & hạn mức',
        page: '/chi-tieu',
      },
    ],
  },
  {
    group: 'Mở rộng & AI-Native',
    items: [
      {
        mode: 'study',
        title: 'Học tập (.ics)',
        subtitle: 'Courses UIT / Moodle',
        page: '/hoc-tap',
      },
      {
        mode: 'hub',
        title: 'BYOK & MCP Hub',
        subtitle: 'Keys, Spotify, OS, Zalo',
        page: '/ket-noi',
      },
    ],
  },
]

export function readChatMode(value: unknown): ChatMode | undefined {
  return typeof value === 'string' && Object.hasOwn(chatModes, value)
    ? (value as ChatMode)
    : undefined
}

export function ModeLabel({ mode }: { mode: ChatMode }) {
  return (
    <span className="chat-mode-label" data-mode={mode}>
      {chatModes[mode].label}
    </span>
  )
}

export function ChatModes({
  mascot,
  onNavigate,
  onTransition,
}: {
  mascot: RefObject<HTMLSpanElement | null>
  onNavigate: (page: string) => void
  onTransition: (active: boolean) => void
}) {
  const [flight, setFlight] = useState<{ mode: ChatMode; style: CSSProperties }>()
  const timer = useRef<number>(undefined)
  useEffect(() => {
    function stopFlight() {
      if (timer.current === undefined) return
      window.clearTimeout(timer.current)
      timer.current = undefined
      onTransition(false)
    }
    function restore(event: PageTransitionEvent) {
      if (!event.persisted) return
      stopFlight()
      setFlight(undefined)
    }
    window.addEventListener('pageshow', restore)
    return () => {
      window.removeEventListener('pageshow', restore)
      stopFlight()
    }
  }, [onTransition])

  function select(mode: ChatMode, page: string, card: HTMLElement) {
    if (timer.current !== undefined) return
    const target = mascot.current?.getBoundingClientRect()
    if (!target?.width || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onNavigate(page)
      return
    }
    const source = card.getBoundingClientRect()
    const x = source.left + source.width / 2
    const y = source.top + source.height / 2
    const dx = target.left + target.width / 2 - x
    const dy = target.top + target.height / 2 - y
    onTransition(true)
    setFlight({
      mode,
      style: {
        '--flight-x': `${x}px`,
        '--flight-y': `${y}px`,
        '--flight-dx': `${dx}px`,
        '--flight-dy': `${dy}px`,
        '--flight-mid-x': `${dx * 0.55}px`,
        '--flight-mid-y': `${dy * 0.7 - 24}px`,
        '--ring-size': `${target.width * 0.94}px`,
      } as CSSProperties,
    })
    timer.current = window.setTimeout(() => onNavigate(page), 520)
  }

  return (
    <>
      <nav className="chat-mode-groups" aria-label="Không gian và kết nối mở rộng">
        {quickSpaces.map((section) => (
          <div key={section.group} className="chat-mode-group">
            <span className="chat-mode-group-label">{section.group}</span>
            <div className="group-cards chat-mode-grid">
              {section.items.map((item) => (
                <a
                  key={item.mode}
                  className="chat-mode-card"
                  data-mode={item.mode}
                  href={item.page}
                  onClick={(event) => {
                    if (
                      event.button !== 0 ||
                      event.metaKey ||
                      event.ctrlKey ||
                      event.shiftKey ||
                      event.altKey
                    )
                      return
                    event.preventDefault()
                    select(item.mode, item.page, event.currentTarget)
                  }}
                >
                  <Icon name={chatModes[item.mode].icon} />
                  <span className="chat-mode-card-copy">
                    <strong>{item.title}</strong>
                    <small>{item.subtitle}</small>
                  </span>
                </a>
              ))}
            </div>
          </div>
        ))}
      </nav>
      {flight && (
        <div
          className="chat-mode-flight"
          data-mode={flight.mode}
          style={flight.style}
          aria-hidden="true"
        >
          <span className="chat-mode-spark" />
          <span className="chat-mode-ring" />
        </div>
      )}
    </>
  )
}
