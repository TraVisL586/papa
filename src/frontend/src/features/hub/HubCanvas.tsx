import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { post } from '../../shared/http'
import { useConfirmDialog } from '../../shared/proactive/ConfirmDialog'
import {
  createOutboundChannel,
  deleteOutboundChannel,
  fetchOutboundChannels,
  testOutboundChannel,
  updateOutboundChannel,
} from '../../shared/proactive/api'
import type {
  OutboundChannel,
  OutboundChannelKind,
  SignalSeverity,
} from '../../shared/proactive/types'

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

const SEVERITY_LABEL: Record<SignalSeverity, string> = {
  calm: 'Mọi mức (calm+)',
  attention: 'Cần chú ý (attention+)',
  urgent: 'Chỉ khẩn cấp (urgent)',
}

export function HubCanvas({ standalone = false }: { standalone?: boolean }) {
  const confirm = useConfirmDialog()
  const [section, setSection] = useState<'byok' | 'mcp' | 'outbound'>('byok')
  const [catalog, setCatalog] = useState<ProviderCatalogItem[]>([])
  const [providers, setProviders] = useState<ByokProvider[]>([])
  const [presets, setPresets] = useState<McpPreset[]>([])
  const [servers, setServers] = useState<McpServer[]>([])
  const [tools, setTools] = useState<CachedTool[]>([])
  const [channels, setChannels] = useState<OutboundChannel[]>([])

  // MCP preset & filter
  const [presetQuery, setPresetQuery] = useState('')
  const [presetCategory, setPresetCategory] = useState('all')
  const [selectedPreset, setSelectedPreset] = useState<McpPreset | null>(null)
  const [riskAck, setRiskAck] = useState(false)
  const [presetEnv, setPresetEnv] = useState<Record<string, string>>({})
  const [presetHeaders, setPresetHeaders] = useState<Record<string, string>>({})
  const [presetEndpoint, setPresetEndpoint] = useState('')
  const [presetArgsText, setPresetArgsText] = useState('')

  // Custom MCP server form
  const [showCustomMcp, setShowCustomMcp] = useState(false)
  const [customName, setCustomName] = useState('')
  const [customTransport, setCustomTransport] = useState<'streamable_http' | 'sse' | 'stdio'>(
    'streamable_http',
  )
  const [customRiskAck, setCustomRiskAck] = useState(false)
  const [customEndpoint, setCustomEndpoint] = useState('')
  const [customCommand, setCustomCommand] = useState('')
  const [customArgs, setCustomArgs] = useState('')

  // BYOK form
  const [pKind, setPKind] = useState('openrouter')
  const [pLabel, setPLabel] = useState('OpenRouter')
  const [pKey, setPKey] = useState('')
  const [pModel, setPModel] = useState('')
  const [pFastModel, setPFastModel] = useState('')
  const [pBaseUrl, setPBaseUrl] = useState('https://openrouter.ai/api/v1')

  // Outbound Push form
  const [outKind, setOutKind] = useState<OutboundChannelKind>('telegram')
  const [outLabel, setOutLabel] = useState('')
  const [outTargetId, setOutTargetId] = useState('')
  const [outEndpoint, setOutEndpoint] = useState('')
  const [outSecret, setOutSecret] = useState('')
  const [outSeverity, setOutSeverity] = useState<SignalSeverity>('attention')

  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const loadAll = useCallback(async () => {
    try {
      const [bRes, prRes, sRes, tRes, outList] = await Promise.all([
        fetch('/api/byok/providers', { cache: 'no-store' }),
        fetch('/api/mcp/presets', { cache: 'no-store' }),
        fetch('/api/mcp/servers', { cache: 'no-store' }),
        fetch('/api/mcp/tools?limit=60', { cache: 'no-store' }),
        fetchOutboundChannels(),
      ])
      if (bRes.ok) {
        const b = (await bRes.json()) as {
          providers?: ByokProvider[]
          catalog?: ProviderCatalogItem[]
        }
        setProviders(b.providers ?? [])
        const cat = b.catalog ?? []
        setCatalog(cat)
        setPModel((prev) => {
          if (prev) return prev
          const orEntry = cat.find((c) => c.id === 'openrouter') ?? cat[0]
          return orEntry?.suggestedModels[0] ?? 'gemini-2.5-flash'
        })
        setPFastModel((prev) => {
          if (prev) return prev
          const orEntry = cat.find((c) => c.id === 'openrouter') ?? cat[0]
          return orEntry?.fastModel ?? ''
        })
      }
      if (prRes.ok) setPresets((await prRes.json()).presets ?? [])
      if (sRes.ok) setServers((await sRes.json()).servers ?? [])
      if (tRes.ok) setTools((await tRes.json()).tools ?? [])
      setChannels(outList)
    } catch {
      setError('Chưa tải được dữ liệu Hub.')
    }
  }, [])

  useEffect(() => {
    void loadAll()
    const onOutbound = () => void loadAll()
    window.addEventListener('papa:outbound-refresh', onOutbound)
    return () => window.removeEventListener('papa:outbound-refresh', onOutbound)
  }, [loadAll])

  const activeCatalog = useMemo(() => catalog.find((c) => c.id === pKind) ?? null, [catalog, pKind])

  const openRouterCatalog = useMemo(
    () => catalog.find((c) => c.id === 'openrouter') ?? null,
    [catalog],
  )

  const categories = useMemo(() => {
    const set = new Set<string>()
    for (const p of presets) set.add(p.category)
    return ['all', ...Array.from(set).sort()]
  }, [presets])

  const filteredPresets = useMemo(() => {
    const q = presetQuery.trim().toLowerCase()
    return presets.filter((p) => {
      if (presetCategory !== 'all' && p.category !== presetCategory) return false
      if (!q) return true
      return (
        p.name.toLowerCase().includes(q) ||
        p.summary.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q)
      )
    })
  }, [presets, presetQuery, presetCategory])

  function onProviderKindChange(next: string) {
    setPKind(next)
    const meta = catalog.find((c) => c.id === next)
    if (meta) {
      setPModel(meta.suggestedModels[0] ?? '')
      setPFastModel(meta.fastModel ?? '')
      setPBaseUrl(meta.defaultBaseUrl ?? '')
      setPLabel(meta.label)
    }
  }

  function fillOpenRouterFree(modelId: string) {
    setPKind('openrouter')
    setPLabel('OpenRouter Free')
    setPBaseUrl(openRouterCatalog?.defaultBaseUrl ?? 'https://openrouter.ai/api/v1')
    setPModel(modelId)
    setPFastModel(openRouterCatalog?.fastModel ?? modelId)
    setNotice(`Đã điền model miễn phí ${modelId}. Chỉ cần dán OpenRouter API key và nhấn Lưu.`)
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
          fastModel: pFastModel.trim() || null,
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
      const res = await fetch(`/api/byok/providers/${encodeURIComponent(id)}/verify`, post({}))
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.error || `Kiểm tra kết nối thất bại (HTTP ${res.status}).`)
      }
      if (data.ok) {
        setNotice(`Kết nối OK (${data.latencyMs} ms)`)
      } else {
        setError(`Thất bại: ${data.error || data.errorCode} (${data.latencyMs} ms)`)
      }
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa kiểm tra được kết nối provider.')
    } finally {
      setBusy(false)
    }
  }

  async function deleteProvider(provider: ByokProvider) {
    const ok = await confirm({
      title: `Xóa provider "${provider.label}"?`,
      body: 'API key đã mã hóa của nhà cung cấp này sẽ bị gỡ khỏi tài khoản.',
      confirmLabel: 'Xóa',
      cancelLabel: 'Hủy',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch(`/api/byok/providers/${encodeURIComponent(provider.id)}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Chưa xóa được provider.')
      }
      setNotice(`Đã xóa provider "${provider.label}".`)
      window.dispatchEvent(new CustomEvent('papa:byok-refresh'))
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa xóa được provider.')
    } finally {
      setBusy(false)
    }
  }

  function openPreset(preset: McpPreset) {
    setSelectedPreset(preset)
    setShowCustomMcp(false)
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

  async function installCustomServer(e: FormEvent) {
    e.preventDefault()
    if (!customName.trim()) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const slug = customName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 48)
      const res = await fetch(
        '/api/mcp/servers',
        post({
          slug: slug || `custom-${Date.now()}`,
          name: customName.trim(),
          transport: customTransport,
          endpointUrl: customTransport === 'stdio' ? null : customEndpoint.trim() || null,
          command: customTransport === 'stdio' ? customCommand.trim() || 'node' : null,
          args:
            customTransport === 'stdio'
              ? customArgs
                  .split('\n')
                  .map((s) => s.trim())
                  .filter(Boolean)
              : [],
          enabled: true,
          riskAcknowledged: customTransport === 'stdio' ? customRiskAck : false,
        }),
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Chưa thêm được Custom MCP server.')
      setCustomName('')
      setCustomEndpoint('')
      setCustomCommand('')
      setCustomArgs('')
      setCustomRiskAck(false)
      setShowCustomMcp(false)
      setNotice('Đã thêm Custom MCP server. Nhấn "Đồng bộ tools" để khám phá công cụ.')
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi thêm Custom MCP server.')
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

  async function deleteServer(server: McpServer) {
    const ok = await confirm({
      title: `Gỡ MCP server "${server.name}"?`,
      body: 'Các công cụ đã đồng bộ từ server này sẽ ngừng khả dụng.',
      confirmLabel: 'Gỡ',
      cancelLabel: 'Hủy',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch(`/api/mcp/servers/${encodeURIComponent(server.id)}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Chưa gỡ được MCP server.')
      }
      setNotice(`Đã gỡ MCP server "${server.name}".`)
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa gỡ được MCP server.')
    } finally {
      setBusy(false)
    }
  }

  async function handleCreateChannel(e: FormEvent) {
    e.preventDefault()
    if (!outLabel.trim()) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await createOutboundChannel({
        kind: outKind,
        label: outLabel.trim(),
        targetId: outKind === 'telegram' ? outTargetId.trim() || null : null,
        endpointUrl: outKind === 'webhook' ? outEndpoint.trim() || null : null,
        secret: outSecret.trim() || null,
        enabled: true,
        minSeverity: outSeverity,
      })
      setOutLabel('')
      setOutTargetId('')
      setOutEndpoint('')
      setOutSecret('')
      setNotice('Đã mã hóa bí mật (AES-256-GCM) và thêm kênh đẩy chủ động.')
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa tạo được kênh đẩy.')
    } finally {
      setBusy(false)
    }
  }

  async function handleToggleChannel(ch: OutboundChannel) {
    setBusy(true)
    setError('')
    try {
      await updateOutboundChannel(ch.id, { enabled: !ch.enabled })
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa cập nhật được trạng thái kênh đẩy.')
    } finally {
      setBusy(false)
    }
  }

  async function handleTestChannel(ch: OutboundChannel) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await testOutboundChannel(ch.id)
      setNotice(
        res.ok
          ? `Đã gửi thử thành công qua "${ch.label}".`
          : `Gửi thử thất bại: ${res.error ?? `HTTP ${res.statusCode ?? '?'}`}`,
      )
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi gửi thử.')
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteChannel(ch: OutboundChannel) {
    const ok = await confirm({
      title: `Xóa kênh đẩy "${ch.label}"?`,
      body: 'PAPA sẽ ngừng gửi thông báo chủ động qua kênh này.',
      confirmLabel: 'Xóa',
      cancelLabel: 'Hủy',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await deleteOutboundChannel(ch.id)
      setNotice(`Đã xóa kênh đẩy "${ch.label}".`)
      window.dispatchEvent(new Event('papa:briefing-refresh'))
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chưa xóa được kênh đẩy.')
    } finally {
      setBusy(false)
    }
  }

  const content = (
    <div className="papa-canvas">
      <div className="papa-subtabs" role="tablist" aria-label="Nhóm kết nối Hub">
        <button
          type="button"
          role="tab"
          aria-selected={section === 'byok'}
          className="papa-subtab"
          onClick={() => setSection('byok')}
        >
          <span>BYOK</span>
          <span className="papa-subtab-count">{providers.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'mcp'}
          className="papa-subtab"
          onClick={() => setSection('mcp')}
        >
          <span>MCP Hub</span>
          <span className="papa-subtab-count">
            {servers.length} · {tools.length} tools
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'outbound'}
          className="papa-subtab"
          onClick={() => setSection('outbound')}
        >
          <span>Đẩy chủ động</span>
          <span className="papa-subtab-count">{channels.length}</span>
        </button>
      </div>

      {error && (
        <p role="alert" className="papa-alert papa-alert-danger">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="papa-alert papa-alert-success">
          {notice}
        </p>
      )}

      {section === 'byok' && (
        <div className="papa-canvas">
          {openRouterCatalog && (
            <section className="papa-card papa-card-accent">
              <div className="papa-card-head">
                <div>
                  <div className="briefing-card-meta">
                    <span className="papa-pill papa-pill-primary">Miễn phí khuyên dùng</span>
                    <span className="papa-pill papa-pill-mono">OpenRouter :free</span>
                  </div>
                  <h3 className="papa-section-title papa-mt-1">
                    Điền nhanh model miễn phí đã đo benchmark
                  </h3>
                  <p className="papa-card-desc">
                    Chọn một model bên dưới để tự động điền Default + Fast judge model (dùng cho{' '}
                    <code className="papa-code">worth_acting_on()</code>).
                  </p>
                </div>
              </div>
              <div className="papa-model-chips">
                {openRouterCatalog.suggestedModels.slice(0, 3).map((modelId) => {
                  const isFree = modelId.endsWith(':free')
                  return (
                    <button
                      key={modelId}
                      type="button"
                      className="papa-model-chip"
                      data-recommended={isFree ? 'true' : undefined}
                      onClick={() => fillOpenRouterFree(modelId)}
                    >
                      {isFree ? '★ ' : ''}
                      {modelId}
                    </button>
                  )
                })}
              </div>
            </section>
          )}

          <section className="papa-card">
            <header className="papa-card-head">
              <div>
                <h2 className="papa-card-title">Bring Your Own Key (AES-256-GCM)</h2>
                <p className="papa-card-desc">
                  Key được mã hóa riêng theo từng tài khoản, không bao giờ lộ ra GET API hay file
                  xuất dữ liệu. Hỗ trợ Gemini, OpenAI, Anthropic, OpenRouter, Ollama &amp; custom
                  URL.
                </p>
              </div>
            </header>

            <form className="papa-form" onSubmit={(e) => void saveProvider(e)}>
              <div className="papa-form-grid">
                <label className="papa-field">
                  <span>Nhà cung cấp</span>
                  <select value={pKind} onChange={(e) => onProviderKindChange(e.target.value)}>
                    {(catalog.length ? catalog : [{ id: 'google', label: 'Google Gemini' }]).map(
                      (c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ),
                    )}
                  </select>
                </label>
                <label className="papa-field">
                  <span>Tên gợi nhớ</span>
                  <input
                    type="text"
                    required
                    value={pLabel}
                    onChange={(e) => setPLabel(e.target.value)}
                    placeholder="Ví dụ: OpenRouter Free"
                  />
                </label>
              </div>

              <div className="papa-form-grid">
                <label className="papa-field">
                  <span>Model chính (chat &amp; tools)</span>
                  <input
                    type="text"
                    required
                    value={pModel}
                    onChange={(e) => setPModel(e.target.value)}
                    placeholder="Model ID"
                  />
                </label>
                <label className="papa-field">
                  <span>Fast model (judge nền)</span>
                  <input
                    type="text"
                    value={pFastModel}
                    onChange={(e) => setPFastModel(e.target.value)}
                    placeholder="Tùy chọn (mặc định theo catalog)"
                  />
                </label>
              </div>

              {activeCatalog?.suggestedModels?.length &&
              !(
                pKind === 'openrouter' &&
                activeCatalog.suggestedModels.every((m) => m.endsWith(':free'))
              ) ? (
                <div className="papa-model-chips">
                  {(pKind === 'openrouter'
                    ? activeCatalog.suggestedModels.filter((m) => !m.endsWith(':free'))
                    : activeCatalog.suggestedModels
                  ).map((m) => (
                    <button
                      key={m}
                      type="button"
                      className="papa-model-chip"
                      onClick={() => setPModel(m)}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              ) : null}

              <div className="papa-form-grid">
                <label className="papa-field">
                  <span>API Key</span>
                  <input
                    type="password"
                    value={pKey}
                    onChange={(e) => setPKey(e.target.value)}
                    placeholder="Để trống nếu dùng Ollama local"
                    autoComplete="off"
                  />
                </label>
                {(pKind === 'ollama' ||
                  pKind === 'openai_compatible' ||
                  pKind === 'openrouter') && (
                  <label className="papa-field">
                    <span>Base URL</span>
                    <input
                      type="url"
                      value={pBaseUrl}
                      onChange={(e) => setPBaseUrl(e.target.value)}
                      placeholder="https://openrouter.ai/api/v1"
                    />
                  </label>
                )}
              </div>

              <div className="papa-row-actions">
                <button type="submit" disabled={busy}>
                  Lưu Provider
                </button>
              </div>
            </form>
          </section>

          <section className="papa-card">
            <h3 className="papa-section-title">Providers đã lưu ({providers.length})</h3>
            {providers.length === 0 ? (
              <p className="papa-empty">
                Chưa có key BYOK nào. Chọn nhanh OpenRouter :free ở trên hoặc dùng Ollama cục bộ.
              </p>
            ) : (
              <ul className="papa-list">
                {providers.map((p) => (
                  <li key={p.id} className="papa-row">
                    <div className="papa-row-main">
                      <div className="papa-row-title">
                        <strong>{p.label}</strong>
                        {p.isPrimary && <span className="papa-pill papa-pill-primary">Chính</span>}
                        {!p.isPrimary && p.isFallback && (
                          <span className="papa-pill papa-pill-info">Dự phòng</span>
                        )}
                      </div>
                      <span className="papa-row-sub papa-pill-mono">
                        {p.provider} / {p.defaultModel}
                        {p.fastModel ? ` (fast: ${p.fastModel})` : ''}
                        {p.keyHint ? ` · ${p.keyHint}` : ' · Local'}
                        {p.lastLatencyMs ? ` · ${p.lastLatencyMs}ms` : ''}
                      </span>
                      {p.lastError && (
                        <span className="papa-alert papa-alert-danger">{p.lastError}</span>
                      )}
                    </div>
                    <div className="papa-row-actions">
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
                        onClick={() => void deleteProvider(p)}
                      >
                        Xóa
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {section === 'mcp' && (
        <div className="papa-canvas">
          <section className="papa-card">
            <header className="papa-card-head">
              <div>
                <h2 className="papa-card-title">MCP Server đang nối ({servers.length})</h2>
                <p className="papa-card-desc">
                  Dynamic Tool Discovery tự động phân loại rủi ro L0–L3 và khóa cứng hành động gửi
                  ra ngoài / xóa / thanh toán ở L3.
                </p>
              </div>
              <button
                type="button"
                className="secondary papa-btn-sm"
                onClick={() => {
                  setShowCustomMcp((prev) => !prev)
                  setSelectedPreset(null)
                }}
              >
                {showCustomMcp ? 'Đóng form' : '+ Custom MCP'}
              </button>
            </header>

            {servers.length === 0 ? (
              <p className="papa-empty">
                Chọn một preset bên dưới hoặc bấm “+ Custom MCP” để gắn server riêng của bạn.
              </p>
            ) : (
              <ul className="papa-list">
                {servers.map((s) => (
                  <li key={s.id} className="papa-row">
                    <div className="papa-row-main">
                      <div className="papa-row-title">
                        <strong>{s.name}</strong>
                        <span className="papa-pill papa-pill-mono">{s.transport}</span>
                        <span
                          className={`papa-pill papa-pill-mono ${
                            s.status === 'connected' ? 'papa-pill-primary' : ''
                          }`}
                        >
                          {s.status} · {s.toolCount} tools
                        </span>
                      </div>
                      {s.lastError && <span className="papa-row-sub">{s.lastError}</span>}
                    </div>
                    <div className="papa-row-actions">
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
                        onClick={() => void deleteServer(s)}
                      >
                        Gỡ
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {showCustomMcp && (
            <section className="papa-card papa-card-accent">
              <h3 className="papa-section-title">Thêm Custom MCP Server</h3>
              <form className="papa-form" onSubmit={(e) => void installCustomServer(e)}>
                <div className="papa-form-grid">
                  <label className="papa-field">
                    <span>Tên hiển thị</span>
                    <input
                      type="text"
                      required
                      placeholder="Ví dụ: Local Obsidian Vault"
                      value={customName}
                      onChange={(e) => setCustomName(e.target.value)}
                    />
                  </label>
                  <label className="papa-field">
                    <span>Transport</span>
                    <select
                      value={customTransport}
                      onChange={(e) => {
                        setCustomTransport(e.target.value as 'streamable_http' | 'sse' | 'stdio')
                        setCustomRiskAck(false)
                      }}
                    >
                      <option value="streamable_http">Streamable HTTP</option>
                      <option value="sse">SSE</option>
                      <option value="stdio">Local stdio</option>
                    </select>
                  </label>
                </div>
                {customTransport === 'stdio' ? (
                  <div className="papa-form-grid">
                    <label className="papa-field">
                      <span>Command</span>
                      <input
                        type="text"
                        required
                        placeholder="npx hoặc node"
                        value={customCommand}
                        onChange={(e) => setCustomCommand(e.target.value)}
                      />
                    </label>
                    <label className="papa-field">
                      <span>Args (mỗi dòng 1 arg)</span>
                      <textarea
                        rows={2}
                        value={customArgs}
                        onChange={(e) => setCustomArgs(e.target.value)}
                      />
                    </label>
                  </div>
                ) : (
                  <label className="papa-field">
                    <span>Endpoint URL</span>
                    <input
                      type="url"
                      required
                      placeholder="https://mcp.example.com/mcp"
                      value={customEndpoint}
                      onChange={(e) => setCustomEndpoint(e.target.value)}
                    />
                  </label>
                )}
                {customTransport === 'stdio' && (
                  <label className="papa-checkbox-row">
                    <input
                      type="checkbox"
                      checked={customRiskAck}
                      onChange={(e) => setCustomRiskAck(e.target.checked)}
                      required
                    />
                    <span>
                      Tôi hiểu rằng máy chủ MCP này chạy lệnh cục bộ (stdio) trên máy và đã kiểm tra
                      nguồn mã đáng tin cậy.
                    </span>
                  </label>
                )}
                <div className="papa-row-actions">
                  <button
                    type="submit"
                    disabled={busy || (customTransport === 'stdio' && !customRiskAck)}
                  >
                    Lưu Custom MCP
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setCustomRiskAck(false)
                      setShowCustomMcp(false)
                    }}
                  >
                    Hủy
                  </button>
                </div>
              </form>
            </section>
          )}

          {selectedPreset && (
            <section
              className={`papa-card ${
                selectedPreset.requiresRiskAck ? 'papa-card-warn' : 'papa-card-accent'
              }`}
            >
              <header className="papa-card-head">
                <div>
                  <h3 className="papa-section-title">Cài đặt: {selectedPreset.name}</h3>
                  <p className="papa-card-desc">{selectedPreset.setupHint}</p>
                </div>
                <button
                  type="button"
                  className="secondary papa-btn-sm"
                  onClick={() => setSelectedPreset(null)}
                >
                  Đóng
                </button>
              </header>
              {selectedPreset.riskWarning && (
                <p role="alert" className="papa-alert papa-alert-warn">
                  ⚠ {selectedPreset.riskWarning}
                </p>
              )}
              <form className="papa-form" onSubmit={(e) => void installPreset(e)}>
                {selectedPreset.transport === 'stdio' ? (
                  <label className="papa-field">
                    <span>Tham số lệnh (mỗi dòng 1 arg)</span>
                    <textarea
                      rows={3}
                      value={presetArgsText}
                      onChange={(e) => setPresetArgsText(e.target.value)}
                    />
                  </label>
                ) : (
                  <label className="papa-field">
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
                  <label key={ek.key} className="papa-field">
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
                  <label key={hk.key} className="papa-field">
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
                {(selectedPreset.requiresRiskAck || selectedPreset.transport === 'stdio') && (
                  <label className="papa-checkbox-row">
                    <input
                      type="checkbox"
                      checked={riskAck}
                      onChange={(e) => setRiskAck(e.target.checked)}
                      required
                    />
                    <span>
                      {selectedPreset.requiresRiskAck
                        ? 'Tôi hiểu rõ rủi ro (kể cả khả năng khóa tài khoản khi dùng connector không chính thức như Zalo local) và tự chịu trách nhiệm.'
                        : 'Tôi hiểu rằng máy chủ MCP này chạy lệnh cục bộ (stdio) trên máy và đã kiểm tra nguồn mã đáng tin cậy.'}
                    </span>
                  </label>
                )}
                <div className="papa-row-actions">
                  <button
                    type="submit"
                    disabled={
                      busy ||
                      ((selectedPreset.requiresRiskAck || selectedPreset.transport === 'stdio') &&
                        !riskAck)
                    }
                  >
                    Thêm MCP Server
                  </button>
                </div>
              </form>
            </section>
          )}

          <section className="papa-card">
            <header className="papa-card-head">
              <div>
                <h3 className="papa-section-title">
                  Thư viện Preset Open-Source ({filteredPresets.length}/{presets.length})
                </h3>
                <p className="papa-card-desc">Tìm theo tên, công dụng hoặc lọc theo danh mục.</p>
              </div>
            </header>

            <div className="papa-form-grid">
              <input
                type="search"
                className="papa-input"
                aria-label="Tìm MCP preset"
                placeholder="Tìm GitHub, Obsidian, Zalo, Spotify, OS…"
                value={presetQuery}
                onChange={(e) => setPresetQuery(e.target.value)}
              />
              <select
                aria-label="Lọc danh mục preset"
                value={presetCategory}
                onChange={(e) => setPresetCategory(e.target.value)}
              >
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat === 'all' ? 'Tất cả danh mục' : cat}
                  </option>
                ))}
              </select>
            </div>

            {filteredPresets.length === 0 ? (
              <p className="papa-empty">Không có preset nào khớp bộ lọc.</p>
            ) : (
              <div className="papa-preset-grid">
                {filteredPresets.map((p) => (
                  <article key={p.id} className="papa-preset-card">
                    <div className="briefing-card-meta">
                      <span className="papa-pill papa-pill-primary">{p.provenanceLabel}</span>
                      <span className="papa-pill">{p.category}</span>
                      {p.requiresRiskAck && (
                        <span className="papa-pill papa-pill-warn">Rủi ro</span>
                      )}
                    </div>
                    <h4>{p.name}</h4>
                    <p>{p.summary}</p>
                    <div className="papa-row-actions">
                      <button
                        type="button"
                        className="secondary papa-btn-sm"
                        onClick={() => openPreset(p)}
                      >
                        Cấu hình
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          {tools.length > 0 && (
            <section className="papa-card">
              <h3 className="papa-section-title">
                Công cụ MCP đã nạp (Dynamic Discovery · {tools.length})
              </h3>
              <ul className="papa-list">
                {tools.slice(0, 30).map((t) => (
                  <li key={t.id} className="papa-row">
                    <div className="papa-row-main">
                      <code className="papa-code">{t.toolName}</code>
                      <span className="papa-row-sub">{t.serverName}</span>
                    </div>
                    <span
                      className={`papa-pill papa-pill-mono ${
                        t.hardLockedL3 ? 'papa-pill-danger' : 'papa-pill-primary'
                      }`}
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

      {section === 'outbound' && (
        <div className="papa-canvas">
          <section className="papa-card">
            <header className="papa-card-head">
              <div>
                <h2 className="papa-card-title">Đẩy chủ động (Telegram / Webhook)</h2>
                <p className="papa-card-desc">
                  Khi <code className="papa-code">worth_acting_on()</code> quyết định{' '}
                  <strong>act</strong> và Attention Gate cho phép, PAPA gửi tin nhắn đầy đủ hành
                  động (giờ, địa điểm, checklist &amp; link) qua kênh ngoài. Token/secret mã hóa
                  AES-256-GCM và bảo vệ chống SSRF.
                </p>
              </div>
            </header>

            <form className="papa-form" onSubmit={(e) => void handleCreateChannel(e)}>
              <div className="papa-form-grid">
                <label className="papa-field">
                  <span>Loại kênh</span>
                  <select
                    value={outKind}
                    onChange={(e) => setOutKind(e.target.value as OutboundChannelKind)}
                  >
                    <option value="telegram">Telegram Bot</option>
                    <option value="webhook">HTTPS Webhook</option>
                  </select>
                </label>
                <label className="papa-field">
                  <span>Tên hiển thị</span>
                  <input
                    type="text"
                    required
                    placeholder={
                      outKind === 'telegram' ? 'Telegram cá nhân' : 'Discord / n8n Webhook'
                    }
                    value={outLabel}
                    onChange={(e) => setOutLabel(e.target.value)}
                  />
                </label>
              </div>

              {outKind === 'telegram' ? (
                <div className="papa-form-grid">
                  <label className="papa-field">
                    <span>Chat ID</span>
                    <input
                      type="text"
                      required
                      placeholder="Ví dụ: 123456789"
                      value={outTargetId}
                      onChange={(e) => setOutTargetId(e.target.value)}
                    />
                  </label>
                  <label className="papa-field">
                    <span>Bot Token (mã hóa AES-256-GCM)</span>
                    <input
                      type="password"
                      required
                      autoComplete="off"
                      placeholder="123456:ABC-DEF..."
                      value={outSecret}
                      onChange={(e) => setOutSecret(e.target.value)}
                    />
                  </label>
                </div>
              ) : (
                <div className="papa-form-grid">
                  <label className="papa-field">
                    <span>HTTPS Webhook URL</span>
                    <input
                      type="url"
                      required
                      placeholder="https://hooks.example.com/papa"
                      value={outEndpoint}
                      onChange={(e) => setOutEndpoint(e.target.value)}
                    />
                  </label>
                  <label className="papa-field">
                    <span>Signing Secret (tùy chọn)</span>
                    <input
                      type="password"
                      autoComplete="off"
                      placeholder="Ký header X-PAPA-Signature-256: sha256=…"
                      value={outSecret}
                      onChange={(e) => setOutSecret(e.target.value)}
                    />
                  </label>
                </div>
              )}

              <div className="papa-form-grid">
                <label className="papa-field">
                  <span>Ngưỡng mức độ tối thiểu</span>
                  <select
                    value={outSeverity}
                    onChange={(e) => setOutSeverity(e.target.value as SignalSeverity)}
                  >
                    <option value="calm">{SEVERITY_LABEL.calm}</option>
                    <option value="attention">{SEVERITY_LABEL.attention}</option>
                    <option value="urgent">{SEVERITY_LABEL.urgent}</option>
                  </select>
                </label>
              </div>

              <div className="papa-row-actions">
                <button type="submit" disabled={busy}>
                  Thêm kênh đẩy
                </button>
              </div>
            </form>
          </section>

          <section className="papa-card">
            <h3 className="papa-section-title">Kênh đã cấu hình ({channels.length})</h3>
            {channels.length === 0 ? (
              <p className="papa-empty">
                Chưa có kênh đẩy chủ động nào. Thêm Telegram Bot hoặc HTTPS Webhook ở trên để nhận
                nhắc việc tức thời.
              </p>
            ) : (
              <ul className="papa-list">
                {channels.map((ch) => (
                  <li key={ch.id} className="papa-row">
                    <div className="papa-row-main">
                      <div className="papa-row-title">
                        <strong>{ch.label}</strong>
                        <span className="papa-pill papa-pill-mono">{ch.kind}</span>
                        <span className={`papa-pill ${ch.enabled ? 'papa-pill-primary' : ''}`}>
                          {ch.enabled ? 'Đang bật' : 'Tạm tắt'}
                        </span>
                        <span className="papa-pill">{SEVERITY_LABEL[ch.minSeverity]}</span>
                      </div>
                      <span className="papa-row-sub papa-pill-mono">
                        {ch.targetId ? `Chat ${ch.targetId}` : (ch.endpointUrl ?? '—')}
                        {ch.secretHint ? ` · Secret ${ch.secretHint}` : ''}
                        {ch.lastSentAt
                          ? ` · Gửi cuối: ${new Date(ch.lastSentAt).toLocaleString('vi-VN', {
                              timeZone: 'Asia/Ho_Chi_Minh',
                            })}`
                          : ''}
                      </span>
                      {ch.lastError && (
                        <span className="papa-alert papa-alert-danger">{ch.lastError}</span>
                      )}
                    </div>
                    <div className="papa-row-actions">
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => void handleTestChannel(ch)}
                      >
                        Gửi thử
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => void handleToggleChannel(ch)}
                      >
                        {ch.enabled ? 'Tắt' : 'Bật'}
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => void handleDeleteChannel(ch)}
                      >
                        Xóa
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  )

  return standalone ? (
    <div className="page-main narrow papa-canvas-standalone">{content}</div>
  ) : (
    content
  )
}
