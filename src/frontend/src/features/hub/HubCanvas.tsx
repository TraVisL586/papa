import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { post } from '../../shared/http'

type ProviderCatalogItem = {
  id: string
  label: string
  requiresKey: boolean
  defaultBaseUrl: string | null
  suggestedModels: string[]
  fastModel: string
  notes: string
}

type ByokProvider = {
  id: string
  provider: string
  label: string
  baseUrl: string | null
  hasApiKey: boolean
  keyHint: string | null
  defaultModel: string
  fastModel: string | null
  isPrimary: boolean
  isFallback: boolean
  lastVerifiedAt: string | null
  lastLatencyMs: number | null
  lastError: string | null
}

type McpPreset = {
  id: string
  name: string
  category: string
  summary: string
  transport: 'streamable_http' | 'sse' | 'stdio'
  defaultCommand?: string
  defaultArgs?: string[]
  defaultEndpointUrl?: string
  envKeys: {
    key: string
    label: string
    required: boolean
    secret: boolean
    placeholder?: string
  }[]
  headerKeys?: {
    key: string
    label: string
    required: boolean
    secret: boolean
    placeholder?: string
  }[]
  sourceRepo: string
  provenanceLabel: string
  requiresRiskAck: boolean
  riskWarning?: string
  setupHint: string
}

type McpServer = {
  id: string
  slug: string
  name: string
  presetId: string | null
  transport: string
  endpointUrl: string | null
  command: string | null
  args: string[]
  enabled: boolean
  status: string
  toolCount: number
  lastError: string | null
}

type CachedTool = {
  id: string
  serverId: string
  serverName: string
  toolName: string
  description: string
  defaultTier: 'L0' | 'L1' | 'L2' | 'L3'
  hardLockedL3: boolean
  policyMode?: string
}

export function HubCanvas({ standalone = false }: { standalone?: boolean }) {
  const [section, setSection] = useState<'byok' | 'mcp'>('byok')
  const [catalog, setCatalog] = useState<ProviderCatalogItem[]>([])
  const [providers, setProviders] = useState<ByokProvider[]>([])
  const [presets, setPresets] = useState<McpPreset[]>([])
  const [servers, setServers] = useState<McpServer[]>([])
  const [tools, setTools] = useState<CachedTool[]>([])
  const [selectedPreset, setSelectedPreset] = useState<McpPreset | null>(null)
  const [riskAck, setRiskAck] = useState(false)
  const [presetEnv, setPresetEnv] = useState<Record<string, string>>({})
  const [presetHeaders, setPresetHeaders] = useState<Record<string, string>>({})
  const [presetEndpoint, setPresetEndpoint] = useState('')
  const [presetArgsText, setPresetArgsText] = useState('')

  // BYOK form
  const [pKind, setPKind] = useState('google')
  const [pLabel, setPLabel] = useState('Gemini chính')
  const [pKey, setPKey] = useState('')
  const [pModel, setPModel] = useState('gemini-2.5-flash')
  const [pBaseUrl, setPBaseUrl] = useState('')

  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const loadAll = useCallback(async () => {
    try {
      const [bRes, prRes, sRes, tRes] = await Promise.all([
        fetch('/api/byok/providers', { cache: 'no-store' }),
        fetch('/api/mcp/presets', { cache: 'no-store' }),
        fetch('/api/mcp/servers', { cache: 'no-store' }),
        fetch('/api/mcp/tools?limit=60', { cache: 'no-store' }),
      ])
      if (bRes.ok) {
        const b = await bRes.json()
        setProviders(b.providers ?? [])
        setCatalog(b.catalog ?? [])
      }
      if (prRes.ok) setPresets((await prRes.json()).presets ?? [])
      if (sRes.ok) setServers((await sRes.json()).servers ?? [])
      if (tRes.ok) setTools((await tRes.json()).tools ?? [])
    } catch {
      setError('Chưa tải được dữ liệu Hub.')
    }
  }, [])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  function onProviderKindChange(next: string) {
    setPKind(next)
    const meta = catalog.find((c) => c.id === next)
    if (meta) {
      setPModel(meta.suggestedModels[0] ?? '')
      setPBaseUrl(meta.defaultBaseUrl ?? '')
      setPLabel(meta.label)
    }
  }

  async function saveProvider(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch(
        '/api/byok/providers',
        post({
          provider: pKind,
          label: pLabel.trim(),
          apiKey: pKey.trim() || null,
          defaultModel: pModel.trim(),
          baseUrl: pBaseUrl.trim() || null,
          isPrimary: providers.length === 0,
        }),
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Chưa lưu được API key.')
      setPKey('')
      setNotice('Đã mã hóa AES-256-GCM và lưu provider thành công.')
      window.dispatchEvent(new CustomEvent('papa:byok-refresh'))
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa lưu được provider.')
    } finally {
      setBusy(false)
    }
  }

  async function verifyProvider(id: string) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch(`/api/byok/providers/${id}/verify`, post({}))
      const data = await res.json()
      setNotice(
        data.ok
          ? `Kết nối OK (${data.latencyMs} ms)`
          : `Thất bại: ${data.error || data.errorCode} (${data.latencyMs} ms)`,
      )
      await loadAll()
    } finally {
      setBusy(false)
    }
  }

  async function deleteProvider(id: string) {
    setBusy(true)
    try {
      await fetch(`/api/byok/providers/${id}`, { method: 'DELETE' })
      window.dispatchEvent(new CustomEvent('papa:byok-refresh'))
      await loadAll()
    } finally {
      setBusy(false)
    }
  }

  function openPreset(preset: McpPreset) {
    setSelectedPreset(preset)
    setRiskAck(false)
    setPresetEnv({})
    setPresetHeaders({})
    setPresetEndpoint(preset.defaultEndpointUrl ?? '')
    setPresetArgsText((preset.defaultArgs ?? []).join('\n'))
    setError('')
    setNotice('')
  }

  async function installPreset(e: FormEvent) {
    e.preventDefault()
    if (!selectedPreset) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const body = {
        slug: selectedPreset.id,
        name: selectedPreset.name,
        presetId: selectedPreset.id,
        transport: selectedPreset.transport,
        endpointUrl: selectedPreset.transport === 'stdio' ? null : presetEndpoint.trim() || null,
        command:
          selectedPreset.transport === 'stdio' ? (selectedPreset.defaultCommand ?? 'node') : null,
        args:
          selectedPreset.transport === 'stdio'
            ? presetArgsText
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean)
            : [],
        env: Object.keys(presetEnv).length ? presetEnv : undefined,
        headers: Object.keys(presetHeaders).length ? presetHeaders : undefined,
        enabled: true,
        riskAcknowledged: riskAck,
      }
      const res = await fetch('/api/mcp/servers', post(body))
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Chưa thêm được MCP server.')
      setSelectedPreset(null)
      setNotice(`Đã thêm "${body.name}". Bấm "Đồng bộ tools" để nạp danh sách công cụ.`)
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi thêm MCP server.')
    } finally {
      setBusy(false)
    }
  }

  async function syncServer(id: string) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch(`/api/mcp/servers/${id}/sync`, post({}))
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Đồng bộ MCP thất bại.')
      setNotice(`Đã đồng bộ ${data.toolCount} công cụ (đã phân loại rủi ro L0–L3).`)
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Đồng bộ MCP thất bại.')
    } finally {
      setBusy(false)
    }
  }

  async function deleteServer(id: string) {
    setBusy(true)
    try {
      await fetch(`/api/mcp/servers/${id}`, { method: 'DELETE' })
      await loadAll()
    } finally {
      setBusy(false)
    }
  }

  const content = (
    <div style={{ display: 'grid', gap: '16px' }}>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <button
          type="button"
          className={section === 'byok' ? undefined : 'secondary'}
          onClick={() => setSection('byok')}
        >
          BYOK · Khóa AI ({providers.length})
        </button>
        <button
          type="button"
          className={section === 'mcp' ? undefined : 'secondary'}
          onClick={() => setSection('mcp')}
        >
          MCP Hub · Tích hợp ({servers.length} · {tools.length} tools)
        </button>
      </div>

      {error && (
        <p role="alert" style={{ margin: 0, color: 'var(--danger, #b42318)' }}>
          {error}
        </p>
      )}
      {notice && (
        <p role="status" style={{ margin: 0, color: 'var(--primary)' }}>
          {notice}
        </p>
      )}

      {section === 'byok' && (
        <div style={{ display: 'grid', gap: '14px' }}>
          <section className="panel" style={{ display: 'grid', gap: '10px' }}>
            <header>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: '1.2rem' }}>
                Bring Your Own Key (Mã hóa AES-256-GCM)
              </h2>
              <p style={{ margin: '4px 0 0', color: 'var(--muted)', fontSize: '0.84rem' }}>
                Key được mã hóa theo từng tài khoản, không bao giờ lộ ra GET API hay file xuất dữ
                liệu. Hỗ trợ Gemini, OpenAI, Anthropic Claude, OpenRouter, Ollama &amp; custom URL.
              </p>
            </header>
            <form onSubmit={(e) => void saveProvider(e)} style={{ display: 'grid', gap: '8px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <select value={pKind} onChange={(e) => onProviderKindChange(e.target.value)}>
                  {(catalog.length ? catalog : [{ id: 'google', label: 'Google Gemini' }]).map(
                    (c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ),
                  )}
                </select>
                <input
                  type="text"
                  required
                  value={pLabel}
                  onChange={(e) => setPLabel(e.target.value)}
                  placeholder="Tên gợi nhớ"
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <input
                  type="text"
                  required
                  value={pModel}
                  onChange={(e) => setPModel(e.target.value)}
                  placeholder="Model ID (vd: gemini-2.5-flash)"
                />
                <input
                  type="password"
                  value={pKey}
                  onChange={(e) => setPKey(e.target.value)}
                  placeholder="API Key (để trống nếu dùng Ollama)"
                  autoComplete="off"
                />
              </div>
              {(pKind === 'ollama' || pKind === 'openai_compatible' || pKind === 'openrouter') && (
                <input
                  type="url"
                  value={pBaseUrl}
                  onChange={(e) => setPBaseUrl(e.target.value)}
                  placeholder="Base URL (vd: http://127.0.0.1:11434/v1)"
                />
              )}
              <div>
                <button type="submit" disabled={busy}>
                  Lưu Provider
                </button>
              </div>
            </form>
          </section>

          <section className="panel" style={{ display: 'grid', gap: '8px' }}>
            <h3 style={{ margin: 0, fontSize: '0.98rem' }}>
              Providers đã lưu ({providers.length})
            </h3>
            {providers.length === 0 ? (
              <p className="empty" style={{ margin: 0 }}>
                Chưa có key BYOK nào. Thêm một key hoặc Ollama cục bộ để bắt đầu chat AI-native.
              </p>
            ) : (
              providers.map((p) => (
                <div
                  key={p.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '10px',
                    padding: '10px',
                    border: '1px solid var(--border)',
                    borderRadius: '10px',
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <strong>{p.label}</strong>{' '}
                    <small style={{ color: 'var(--primary)' }}>
                      {p.isPrimary ? '· Chính' : p.isFallback ? '· Dự phòng' : ''}
                    </small>
                    <div
                      style={{
                        fontSize: '0.8rem',
                        color: 'var(--muted)',
                        fontFamily: 'var(--font-mono)',
                      }}
                    >
                      {p.provider} / {p.defaultModel} {p.keyHint ? `· ${p.keyHint}` : '· Local'}
                      {p.lastLatencyMs ? ` · ${p.lastLatencyMs}ms` : ''}
                    </div>
                    {p.lastError && (
                      <small style={{ color: 'var(--danger, #b42318)' }}>{p.lastError}</small>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void verifyProvider(p.id)}
                    >
                      Kiểm tra
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void deleteProvider(p.id)}
                    >
                      Xóa
                    </button>
                  </div>
                </div>
              ))
            )}
          </section>
        </div>
      )}

      {section === 'mcp' && (
        <div style={{ display: 'grid', gap: '14px' }}>
          <section className="panel" style={{ display: 'grid', gap: '10px' }}>
            <h2 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: '1.2rem' }}>
              MCP Server đang nối ({servers.length})
            </h2>
            {servers.length === 0 ? (
              <p className="empty" style={{ margin: 0 }}>
                Chọn một preset bên dưới (PAPA OS Companion, Courses UIT, Spotify, Zalo local stdio,
                Obsidian, GitHub, Screenpipe, ActivityWatch, Firefly III, Actual Budget…) để gắn vào
                PAPA.
              </p>
            ) : (
              servers.map((s) => (
                <div
                  key={s.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '10px',
                    padding: '10px',
                    border: '1px solid var(--border)',
                    borderRadius: '10px',
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <strong>{s.name}</strong>
                    <div
                      style={{
                        fontSize: '0.8rem',
                        color: 'var(--muted)',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {s.transport} · {s.status} · {s.toolCount} tools
                    </div>
                    {s.lastError && (
                      <small style={{ color: 'var(--danger, #b42318)' }}>{s.lastError}</small>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void syncServer(s.id)}
                    >
                      Đồng bộ tools
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void deleteServer(s.id)}
                    >
                      Gỡ
                    </button>
                  </div>
                </div>
              ))
            )}
          </section>

          {selectedPreset && (
            <section
              className="panel"
              style={{
                display: 'grid',
                gap: '10px',
                borderColor: selectedPreset.requiresRiskAck
                  ? 'var(--warning, #b54708)'
                  : 'var(--primary)',
              }}
            >
              <header
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <h3 style={{ margin: 0 }}>Cài đặt: {selectedPreset.name}</h3>
                <button type="button" className="secondary" onClick={() => setSelectedPreset(null)}>
                  Đóng
                </button>
              </header>
              <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--muted)' }}>
                {selectedPreset.setupHint}
              </p>
              {selectedPreset.riskWarning && (
                <p
                  role="alert"
                  style={{
                    margin: 0,
                    padding: '8px 10px',
                    borderRadius: '8px',
                    border: '1px solid var(--warning, #b54708)',
                    fontSize: '0.84rem',
                  }}
                >
                  {selectedPreset.riskWarning}
                </p>
              )}
              <form onSubmit={(e) => void installPreset(e)} style={{ display: 'grid', gap: '8px' }}>
                {selectedPreset.transport === 'stdio' ? (
                  <label style={{ display: 'grid', gap: '4px', fontSize: '0.84rem' }}>
                    <span>Tham số lệnh (mỗi dòng 1 arg)</span>
                    <textarea
                      rows={3}
                      value={presetArgsText}
                      onChange={(e) => setPresetArgsText(e.target.value)}
                    />
                  </label>
                ) : (
                  <label style={{ display: 'grid', gap: '4px', fontSize: '0.84rem' }}>
                    <span>Endpoint URL</span>
                    <input
                      type="url"
                      required
                      value={presetEndpoint}
                      onChange={(e) => setPresetEndpoint(e.target.value)}
                    />
                  </label>
                )}
                {selectedPreset.envKeys.map((ek) => (
                  <label key={ek.key} style={{ display: 'grid', gap: '4px', fontSize: '0.84rem' }}>
                    <span>{ek.label}</span>
                    <input
                      type={ek.secret ? 'password' : 'text'}
                      required={ek.required}
                      placeholder={ek.placeholder}
                      value={presetEnv[ek.key] ?? ''}
                      onChange={(e) =>
                        setPresetEnv((prev) => ({ ...prev, [ek.key]: e.target.value }))
                      }
                    />
                  </label>
                ))}
                {(selectedPreset.headerKeys ?? []).map((hk) => (
                  <label key={hk.key} style={{ display: 'grid', gap: '4px', fontSize: '0.84rem' }}>
                    <span>
                      {hk.label} {hk.required ? '*' : ''}
                    </span>
                    <input
                      type={hk.secret ? 'password' : 'text'}
                      required={hk.required}
                      placeholder={hk.placeholder}
                      value={presetHeaders[hk.key] ?? ''}
                      onChange={(e) =>
                        setPresetHeaders((prev) => ({ ...prev, [hk.key]: e.target.value }))
                      }
                    />
                  </label>
                ))}
                {selectedPreset.requiresRiskAck && (
                  <label
                    style={{
                      display: 'flex',
                      gap: '8px',
                      alignItems: 'center',
                      fontSize: '0.84rem',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={riskAck}
                      onChange={(e) => setRiskAck(e.target.checked)}
                      required
                    />
                    <span>
                      Tôi hiểu rõ rủi ro và tự chịu trách nhiệm khi chạy kết nối này cục bộ.
                    </span>
                  </label>
                )}
                <div>
                  <button
                    type="submit"
                    disabled={busy || (selectedPreset.requiresRiskAck && !riskAck)}
                  >
                    Thêm MCP Server
                  </button>
                </div>
              </form>
            </section>
          )}

          <section className="panel" style={{ display: 'grid', gap: '10px' }}>
            <h3 style={{ margin: 0, fontSize: '1rem' }}>Thư viện Preset Open-Source (1-Click)</h3>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                gap: '10px',
              }}
            >
              {presets.map((p) => (
                <article
                  key={p.id}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: '10px',
                    padding: '12px',
                    display: 'grid',
                    gap: '6px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '6px' }}>
                    <strong style={{ fontSize: '0.9rem' }}>{p.name}</strong>
                  </div>
                  <small style={{ color: 'var(--primary)', fontWeight: 600 }}>
                    {p.provenanceLabel} · {p.category}
                  </small>
                  <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--muted)' }}>
                    {p.summary}
                  </p>
                  <div>
                    <button type="button" className="secondary" onClick={() => openPreset(p)}>
                      Cấu hình
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>

          {tools.length > 0 && (
            <section className="panel" style={{ display: 'grid', gap: '8px' }}>
              <h3 style={{ margin: 0, fontSize: '0.96rem' }}>
                Công cụ MCP đã nạp (Dynamic Discovery index · {tools.length})
              </h3>
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '6px' }}>
                {tools.slice(0, 30).map((t) => (
                  <li
                    key={t.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: '8px',
                      padding: '6px 8px',
                      borderBottom: '1px solid var(--border)',
                      fontSize: '0.84rem',
                    }}
                  >
                    <div>
                      <code style={{ fontFamily: 'var(--font-mono)' }}>{t.toolName}</code>
                      <small style={{ color: 'var(--muted)', display: 'block' }}>
                        {t.serverName}
                      </small>
                    </div>
                    <span
                      style={{
                        fontSize: '0.72rem',
                        fontWeight: 700,
                        padding: '2px 7px',
                        borderRadius: '999px',
                        border: '1px solid var(--border)',
                        alignSelf: 'center',
                        color: t.hardLockedL3 ? 'var(--danger, #b42318)' : 'var(--primary)',
                      }}
                    >
                      {t.hardLockedL3 ? 'L3 Locked' : t.defaultTier}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  )

  return standalone ? <main className="narrow">{content}</main> : content
}
