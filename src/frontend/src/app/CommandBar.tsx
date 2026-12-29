import { useEffect, useMemo, useRef, useState } from 'react'
import type { DemoScenarioId } from '../shared/proactive/types'
import { Icon } from '../shared/ui/Icon'
import { navigate } from './router'

interface CommandAction {
  id: string
  group: string
  label: string
  hint?: string
  shortcut?: string
  run: () => void
}

export function CommandBar({
  open,
  onClose,
  demoMode,
  proactiveReady = false,
  onToggleTheme,
  onRunDemoScenario,
  onOpenAmbient,
  onSelectCanvas,
}: {
  open: boolean
  onClose: () => void
  demoMode?: boolean
  proactiveReady?: boolean
  onToggleTheme: () => void
  onRunDemoScenario?: (id: DemoScenarioId) => void
  onOpenAmbient: () => void
  onSelectCanvas?: (tab: 'shopping' | 'finance' | 'calendar' | 'workshop' | 'ops') => void
}) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setQuery('')
      setActiveIndex(0)
      window.setTimeout(() => inputRef.current?.focus(), 0)
    }
  }, [open])

  const actions = useMemo<CommandAction[]>(() => {
    const items: CommandAction[] = [
      {
        id: 'nav-home',
        group: 'Điều hướng',
        label: 'Trang chủ · Living Briefing & Chat',
        hint: '/',
        run: () => navigate('/'),
      },
      {
        id: 'nav-inbox',
        group: 'Điều hướng',
        label: 'Hộp thư hành động',
        hint: '/hop-thu',
        run: () => navigate('/hop-thu'),
      },
      {
        id: 'nav-ops',
        group: 'Điều hướng',
        label: 'Hoạt động nền & Nhật ký tự chủ',
        hint: '/hoat-dong-nen',
        run: () => navigate('/hoat-dong-nen'),
      },
      {
        id: 'nav-shopping',
        group: 'Điều hướng',
        label: 'Mua sắm & Giỏ hàng Abby',
        hint: '/mua-sam',
        run: () => navigate('/mua-sam'),
      },
      {
        id: 'nav-finance',
        group: 'Điều hướng',
        label: 'Tài chính & Dự báo dòng tiền',
        hint: '/tai-chinh',
        run: () => navigate('/tai-chinh'),
      },
      {
        id: 'nav-personal',
        group: 'Điều hướng',
        label: 'Lịch cá nhân & Cuộc hẹn',
        hint: '/ca-nhan',
        run: () => navigate('/ca-nhan'),
      },
      {
        id: 'nav-workshop',
        group: 'Điều hướng',
        label: 'Sự kiện & Đăng ký Pretix',
        hint: '/workshop',
        run: () => navigate('/workshop'),
      },
      {
        id: 'nav-account',
        group: 'Điều hướng',
        label: 'Tài khoản, AI Memory & Quyền riêng tư',
        hint: '/tai-khoan',
        run: () => navigate('/tai-khoan'),
      },
      ...(proactiveReady
        ? [
            {
              id: 'sys-ambient',
              group: 'Hệ thống',
              label: 'Mở Cài đặt tự chủ & Tại sao PAPA im lặng?',
              hint: 'L0–L3',
              run: () => onOpenAmbient(),
            },
          ]
        : []),
      {
        id: 'sys-theme',
        group: 'Hệ thống',
        label: 'Chuyển giao diện Sáng / Tối',
        hint: 'Atelier Ivory / Obsidian',
        run: () => onToggleTheme(),
      },
    ]
    if (onSelectCanvas) {
      items.push(
        {
          id: 'canvas-shopping',
          group: 'Live Canvas',
          label: 'Mở Canvas: Giỏ hàng & Spend Guard',
          run: () => {
            navigate('/')
            onSelectCanvas('shopping')
          },
        },
        {
          id: 'canvas-finance',
          group: 'Live Canvas',
          label: 'Mở Canvas: Ví & Dòng tiền',
          run: () => {
            navigate('/')
            onSelectCanvas('finance')
          },
        },
        {
          id: 'canvas-calendar',
          group: 'Live Canvas',
          label: 'Mở Canvas: Lịch hôm nay',
          run: () => {
            navigate('/')
            onSelectCanvas('calendar')
          },
        },
        {
          id: 'canvas-ops',
          group: 'Live Canvas',
          label: 'Mở Canvas: Sổ tự chủ & Hoàn tác',
          run: () => {
            navigate('/')
            onSelectCanvas('ops')
          },
        },
      )
    }
    if (demoMode && onRunDemoScenario) {
      items.push(
        {
          id: 'demo-triage',
          group: 'Demo Scenarios',
          label: 'Proactive Inbox & Ripple Triage',
          hint: 'Chạy kịch bản',
          run: () => onRunDemoScenario('proactive-triage'),
        },
        {
          id: 'demo-shopping',
          group: 'Demo Scenarios',
          label: 'Duet Shopping & L2 Auto-Undo',
          hint: 'Chạy kịch bản',
          run: () => onRunDemoScenario('genui-shopping'),
        },
        {
          id: 'demo-calendar',
          group: 'Demo Scenarios',
          label: 'Quiet Hours, Live Call & L3 Safety',
          hint: 'Chạy kịch bản',
          run: () => onRunDemoScenario('hitl-calendar'),
        },
        {
          id: 'demo-memory',
          group: 'Demo Scenarios',
          label: 'Memory Cascade & Earned Autonomy',
          hint: 'Chạy kịch bản',
          run: () => onRunDemoScenario('adaptive-memory'),
        },
      )
    }
    return items
  }, [demoMode, proactiveReady, onOpenAmbient, onRunDemoScenario, onSelectCanvas, onToggleTheme])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return actions
    return actions.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        (item.hint ?? '').toLowerCase().includes(q),
    )
  }, [actions, query])

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  if (!open) return null

  const groups: { name: string; items: { action: CommandAction; index: number }[] }[] = []
  filtered.forEach((action, index) => {
    let group = groups.find((g) => g.name === action.group)
    if (!group) {
      group = { name: action.group, items: [] }
      groups.push(group)
    }
    group.items.push({ action, index })
  })

  function execute(item: CommandAction | undefined) {
    if (!item) return
    onClose()
    item.run()
  }

  return (
    <div
      className="cmd-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Thanh lệnh nhanh PAPA"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="cmd-dialog">
        <div className="cmd-input-row">
          <Icon name="search" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            placeholder="Tìm màn hình, mở Canvas, hoặc chạy kịch bản Demo…"
            aria-label="Tìm lệnh"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                onClose()
              } else if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActiveIndex((prev) => Math.min(prev + 1, Math.max(filtered.length - 1, 0)))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActiveIndex((prev) => Math.max(prev - 1, 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                execute(filtered[activeIndex])
              }
            }}
          />
          <span className="papa-kbd">Esc</span>
        </div>

        <div className="cmd-list" role="listbox">
          {groups.length === 0 ? (
            <p className="empty" style={{ padding: '16px' }}>
              Không tìm thấy lệnh phù hợp.
            </p>
          ) : (
            groups.map((group) => (
              <div key={group.name}>
                <div className="cmd-group-label">{group.name}</div>
                {group.items.map(({ action, index }) => (
                  <button
                    key={action.id}
                    type="button"
                    role="option"
                    aria-selected={index === activeIndex}
                    className="cmd-item"
                    data-active={index === activeIndex ? 'true' : undefined}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => execute(action)}
                  >
                    <span className="cmd-item-left">
                      <span>{action.label}</span>
                      {action.hint && <small>{action.hint}</small>}
                    </span>
                    {action.shortcut && <span className="papa-kbd">{action.shortcut}</span>}
                  </button>
                ))}
              </div>
            ))
          )}
        </div>

        <div className="cmd-foot">
          <span>↑↓ để chọn · Enter để mở</span>
          <span className="font-mono">PAPA Command</span>
        </div>
      </div>
    </div>
  )
}
