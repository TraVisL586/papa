import { useEffect, useId, useState, type FormEvent } from 'react'
import { post } from '../../shared/http'
import { Icon } from '../../shared/ui/Icon'

const MAX_PREFERENCES = 12

const EVENT_GROUPS: Array<{ title: string; items: string[] }> = [
  {
    title: 'Thể loại sự kiện',
    items: [
      'Nhạc sống & Concert',
      'Sân khấu & Kịch nói',
      'Hội thảo & Workshop',
      'Hài độc thoại (Stand-up)',
      'Thể thao & Watch Party',
      'Tham quan & Trải nghiệm',
    ],
  },
  {
    title: 'Show & chủ đề nổi bật',
    items: [
      'Anh Trai Vượt Ngàn Chông Gai',
      'Anh Trai Say Hi',
      'Những Thành Phố Mơ Màng',
      'Kịch IDECAF',
      'Đêm nhạc Acoustic / Indie',
      'Workshop làm gốm / thủ công',
      'Workshop làm bánh',
    ],
  },
]

const PRESET_SET = new Set(
  EVENT_GROUPS.flatMap((group) => group.items.map((item) => item.toLowerCase())),
)

const BUDGET_PRESETS = [
  { label: '100k', value: 100_000 },
  { label: '300k', value: 300_000 },
  { label: '500k', value: 500_000 },
  { label: '1 triệu', value: 1_000_000 },
  { label: '2 triệu', value: 2_000_000 },
]

export function EventPreferencesSection() {
  const customInputId = useId()
  const maxBudgetInputId = useId()
  const [selected, setSelected] = useState<string[]>([])
  const [customDraft, setCustomDraft] = useState('')
  const [maxBudgetText, setMaxBudgetText] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [isError, setIsError] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/workshop/profile', { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) return
        const profile = await response.json()
        if (controller.signal.aborted) return
        if (Array.isArray(profile.preferredKeywords)) {
          const clean = [
            ...new Set<string>(
              profile.preferredKeywords.filter(
                (keyword: unknown) => typeof keyword === 'string' && keyword.trim(),
              ),
            ),
          ]
          setSelected(clean.slice(0, MAX_PREFERENCES))
        }
        if (typeof profile.maxBudgetVnd === 'number') {
          setMaxBudgetText(String(profile.maxBudgetVnd))
        }
      })
      .catch(() => {})
    return () => controller.abort()
  }, [])

  function isSelected(label: string) {
    const lower = label.toLowerCase()
    return selected.some((item) => item.toLowerCase() === lower)
  }

  function toggleItem(label: string) {
    setStatus('')
    const lower = label.toLowerCase()
    if (selected.some((item) => item.toLowerCase() === lower)) {
      setSelected((current) => current.filter((item) => item.toLowerCase() !== lower))
      return
    }
    if (selected.length >= MAX_PREFERENCES) {
      setStatus(`Bạn có thể chọn tối đa ${MAX_PREFERENCES} sở thích.`)
      return
    }
    setSelected((current) => [...current, label])
  }

  function addCustomItem() {
    const trimmed = customDraft.trim().slice(0, 60)
    if (!trimmed) return
    setStatus('')
    const lower = trimmed.toLowerCase()
    if (selected.some((item) => item.toLowerCase() === lower)) {
      setCustomDraft('')
      return
    }
    if (selected.length >= MAX_PREFERENCES) {
      setStatus(`Bạn có thể chọn tối đa ${MAX_PREFERENCES} sở thích.`)
      return
    }
    setSelected((current) => [...current, trimmed])
    setCustomDraft('')
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setStatus('')
    try {
      const preferredKeywords = [
        ...new Set(selected.map((item) => item.trim()).filter(Boolean)),
      ].slice(0, MAX_PREFERENCES)
      const trimmedBudget = maxBudgetText.trim()
      const maxBudgetVnd = trimmedBudget ? Number(trimmedBudget) : null
      if (maxBudgetVnd !== null && (!Number.isSafeInteger(maxBudgetVnd) || maxBudgetVnd < 0)) {
        throw new Error('Ngân sách tối đa phải là số nguyên không âm (VND).')
      }
      const saveRes = await fetch(
        '/api/workshop/profile',
        post({ preferredKeywords, maxBudgetVnd }),
      )
      if (!saveRes.ok) {
        const err = await saveRes.json().catch(() => ({}))
        throw new Error(err.error || 'Chưa lưu được sở thích tham gia sự kiện.')
      }
      setSelected(preferredKeywords)
      setIsError(false)
      setStatus('Đã lưu sở thích tham gia sự kiện.')
      window.dispatchEvent(new Event('papa-demo-workshop-preferences-saved'))
      void fetch('/api/workshop/proactive/run', post({})).catch(() => {})
    } catch (err) {
      setIsError(true)
      setStatus(err instanceof Error ? err.message : 'Chưa lưu được sở thích tham gia sự kiện.')
    } finally {
      setBusy(false)
    }
  }

  const customSelected = selected.filter((item) => !PRESET_SET.has(item.toLowerCase()))
  const currentBudgetNum = maxBudgetText.trim() ? Number(maxBudgetText.trim()) : null

  return (
    <section
      className="panel workshop-preferences-panel"
      aria-labelledby="workshop-preferences-title"
    >
      <div className="personal-profile-head">
        <span className="call-avatar" aria-hidden="true">
          <Icon name="ticket" />
        </span>
        <div>
          <h2 id="workshop-preferences-title">Sở thích tham gia sự kiện</h2>
          <p>
            Tick chọn các thể loại và sự kiện bạn quan tâm ({selected.length}/{MAX_PREFERENCES}).
          </p>
        </div>
      </div>

      <form className="event-pref-form" onSubmit={handleSubmit}>
        {EVENT_GROUPS.map((group) => (
          <div key={group.title} className="event-pref-group">
            <h3>{group.title}</h3>
            <div className="event-pref-grid" role="group" aria-label={group.title}>
              {group.items.map((item) => {
                const checked = isSelected(item)
                const disabled = !checked && selected.length >= MAX_PREFERENCES
                return (
                  <label
                    key={item}
                    data-demo-workshop={item === 'Workshop làm bánh' ? 'baking' : undefined}
                    className={checked ? 'event-pref-chip is-selected' : 'event-pref-chip'}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled || busy}
                      onChange={() => toggleItem(item)}
                    />
                    <span className="event-pref-check" aria-hidden="true">
                      {checked ? '✓' : '+'}
                    </span>
                    <span>{item}</span>
                  </label>
                )
              })}
            </div>
          </div>
        ))}

        {customSelected.length > 0 && (
          <div className="event-pref-group">
            <h3>Sở thích tự thêm</h3>
            <div className="event-pref-grid">
              {customSelected.map((item) => (
                <label key={item} className="event-pref-chip is-selected">
                  <input
                    type="checkbox"
                    checked
                    disabled={busy}
                    onChange={() => toggleItem(item)}
                  />
                  <span className="event-pref-check" aria-hidden="true">
                    ×
                  </span>
                  <span>{item}</span>
                </label>
              ))}
            </div>
          </div>
        )}

        <div className="event-pref-custom">
          <label htmlFor={customInputId}>Thêm sở thích khác (tùy chọn)</label>
          <div className="event-pref-custom-row">
            <input
              id={customInputId}
              type="text"
              maxLength={60}
              placeholder="Ví dụ: liveshow Hoàng Dũng, kịch Hồng Vân, workshop vẽ..."
              value={customDraft}
              onChange={(e) => setCustomDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addCustomItem()
                }
              }}
            />
            <button
              type="button"
              className="secondary"
              disabled={busy || !customDraft.trim() || selected.length >= MAX_PREFERENCES}
              onClick={addCustomItem}
            >
              Thêm
            </button>
          </div>
        </div>

        <div className="event-pref-budget">
          <label htmlFor={maxBudgetInputId}>Ngân sách tối đa mỗi sự kiện (VND, tùy chọn)</label>
          <div className="event-pref-budget-pills">
            {BUDGET_PRESETS.map((preset) => {
              const active = currentBudgetNum === preset.value
              return (
                <button
                  key={preset.value}
                  type="button"
                  className={
                    active ? 'secondary event-budget-pill is-active' : 'secondary event-budget-pill'
                  }
                  aria-pressed={active}
                  disabled={busy}
                  onClick={() => setMaxBudgetText(active ? '' : String(preset.value))}
                >
                  {preset.label}
                </button>
              )
            })}
          </div>
          <input
            id={maxBudgetInputId}
            type="number"
            min={0}
            step={10000}
            placeholder="Hoặc nhập mức giá khác, ví dụ 500000"
            value={maxBudgetText}
            onChange={(e) => setMaxBudgetText(e.target.value)}
          />
        </div>

        <div className="actions">
          <button type="submit" disabled={busy}>
            {busy ? 'Đang lưu…' : 'Lưu sở thích'}
          </button>
        </div>
        {status && (
          <p role={isError ? 'alert' : 'status'} className="workshop-note">
            {status}
          </p>
        )}
      </form>
    </section>
  )
}
