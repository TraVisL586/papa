import { useEffect, useMemo, useRef, useState } from 'react'
import type { DemoScenarioId } from '../shared/proactive/types'
import { Icon } from '../shared/ui/Icon'
import { navigate } from './router'

type CanvasTab = 'calendar' | 'study' | 'expenses' | 'hub' | 'ops'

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
  onSelectCanvas?: (tab: CanvasTab) => void
}) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [navMode, setNavMode] = useState<'keyboard' | 'pointer'>('keyboard')
  const inputRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const triggerRef = useRef<HTMLElement | null>(null)
  const didExecuteRef = useRef(false)
  const itemRefs = useRef<Map<number, HTMLButtonElement | null>>(new Map())

  useEffect(() => {
    const dialog = dialogRef.current
    if (open) {
      didExecuteRef.current = false
      triggerRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null
      setQuery('')
      setActiveIndex(0)
      if (dialog && !dialog.open) dialog.showModal()
      window.setTimeout(() => inputRef.current?.focus(), 0)
    } else if (dialog?.open) {
      dialog.close()
      if (!didExecuteRef.current) {
        window.setTimeout(() => triggerRef.current?.focus(), 0)
      }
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
        id: 'nav-study',
        group: 'Điều hướng',
        label: 'Học tập (.ics) · Courses UIT / Moodle',
        hint: '/hoc-tap',
        run: () => navigate('/hoc-tap'),
      },
      {
        id: 'nav-expenses',
        group: 'Điều hướng',
        label: 'Chi tiêu & Hóa đơn định kỳ',
        hint: '/chi-tieu',
        run: () => navigate('/chi-tieu'),
      },
      {
        id: 'nav-hub',
        group: 'Điều hướng',
        label: 'BYOK, MCP Hub & Đẩy chủ động',
        hint: '/ket-noi',
        run: () => navigate('/ket-noi'),
      },
      {
        id: 'nav-personal',
        group: 'Điều hướng',
        label: 'Lịch cá nhân & Cuộc hẹn',
        hint: '/ca-nhan',
        run: () => navigate('/ca-nhan'),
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
        label: 'Mục tiêu dài hạn, Watchers & Nhật ký',
        hint: '/hoat-dong-nen',
        run: () => navigate('/hoat-dong-nen'),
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
        hint: 'Warm Paper / Obsidian',
        run: () => onToggleTheme(),
      },
    ]
    if (onSelectCanvas) {
      const openLiveCanvas = (tab: CanvasTab) => {
        navigate('/')
        onSelectCanvas(tab)
        window.setTimeout(
          () => window.dispatchEvent(new CustomEvent('papa:select-canvas', { detail: { tab } })),
          0,
        )
      }
      items.push(
        {
          id: 'canvas-calendar',
          group: 'Live Canvas',
          label: 'Mở Canvas: Lịch hôm nay',
          run: () => openLiveCanvas('calendar'),
        },
        {
          id: 'canvas-study',
          group: 'Live Canvas',
          label: 'Mở Canvas: Học tập (.ics)',
          run: () => openLiveCanvas('study'),
        },
        {
          id: 'canvas-expenses',
          group: 'Live Canvas',
          label: 'Mở Canvas: Chi tiêu & Hóa đơn',
          run: () => openLiveCanvas('expenses'),
        },
        {
          id: 'canvas-hub',
          group: 'Live Canvas',
          label: 'Mở Canvas: BYOK & MCP Hub',
          run: () => openLiveCanvas('hub'),
        },
        {
          id: 'canvas-ops',
          group: 'Live Canvas',
          label: 'Mở Canvas: Tự chủ & Watchers',
          run: () => openLiveCanvas('ops'),
        },
      )
    }
    if (demoMode && onRunDemoScenario) {
      items.push(
        {
          id: 'demo-study',
          group: 'Demo Scenarios',
          label: 'Study .ics × Calendar Free-Slot Triage',
          hint: 'Chạy kịch bản',
          run: () => onRunDemoScenario('study-calendar-triage'),
        },
        {
          id: 'demo-expense',
          group: 'Demo Scenarios',
          label: 'Personal Budget 88% & Bill Guard',
          hint: 'Chạy kịch bản',
          run: () => onRunDemoScenario('expense-budget-guard'),
        },
        {
          id: 'demo-mcp',
          group: 'Demo Scenarios',
          label: 'Quiet Hours, L2 Undo & L3 Hard-Lock',
          hint: 'Chạy kịch bản',
          run: () => onRunDemoScenario('mcp-hitl-safety'),
        },
        {
          id: 'demo-watcher',
          group: 'Demo Scenarios',
          label: 'Custom Watcher, Memory & Promotion',
          hint: 'Chạy kịch bản',
          run: () => onRunDemoScenario('adaptive-watcher-memory'),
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
    setNavMode('keyboard')
  }, [query])

  useEffect(() => {
    if (!open || navMode !== 'keyboard') return
    itemRefs.current.get(activeIndex)?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex, navMode])

  if (!open) return <dialog ref={dialogRef} className="cmd-backdrop" aria-hidden="true" />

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
    didExecuteRef.current = true
    onClose()
    item.run()
  }

  return (
    <dialog
      ref={dialogRef}
      className="cmd-backdrop"
      aria-label="Thanh lệnh nhanh PAPA"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <button
        type="button"
        tabIndex={-1}
        className="papa-dialog-scrim"
        aria-label="Đóng thanh lệnh nhanh"
        onClick={onClose}
      />
      <div className="cmd-dialog">
        <div className="cmd-input-row">
          <Icon name="search" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls="papa-cmd-listbox"
            aria-activedescendant={
              filtered.length
                ? `papa-cmd-opt-${Math.min(activeIndex, filtered.length - 1)}`
                : undefined
            }
            placeholder="Tìm màn hình, mở Canvas, hoặc chạy kịch bản Demo…"
            aria-label="Tìm lệnh"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                onClose()
              } else if (e.key === 'ArrowDown') {
                e.preventDefault()
                setNavMode('keyboard')
                setActiveIndex((prev) => (filtered.length ? (prev + 1) % filtered.length : 0))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setNavMode('keyboard')
                setActiveIndex((prev) =>
                  filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0,
                )
              } else if (e.key === 'Enter') {
                e.preventDefault()
                execute(filtered[activeIndex])
              }
            }}
          />
          <span className="papa-kbd">Esc</span>
        </div>

        <div
          id="papa-cmd-listbox"
          className="cmd-list"
          role="listbox"
          aria-label="Danh sách lệnh nhanh"
        >
          {groups.length === 0 ? (
            <p className="papa-empty">Không tìm thấy lệnh phù hợp.</p>
          ) : (
            groups.map((group) => (
              <div key={group.name}>
                <div className="cmd-group-label">{group.name}</div>
                {group.items.map(({ action, index }) => (
                  <button
                    key={action.id}
                    id={`papa-cmd-opt-${index}`}
                    ref={(node) => {
                      if (node) itemRefs.current.set(index, node)
                      else itemRefs.current.delete(index)
                    }}
                    type="button"
                    role="option"
                    aria-selected={index === activeIndex}
                    className="cmd-item"
                    data-active={index === activeIndex ? 'true' : undefined}
                    onMouseMove={() => {
                      if (navMode !== 'pointer') setNavMode('pointer')
                      if (activeIndex !== index) setActiveIndex(index)
                    }}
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
    </dialog>
  )
}
