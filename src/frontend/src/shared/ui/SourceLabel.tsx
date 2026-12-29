const labels = {
  live: { vi: 'Thật', en: 'Live' },
  sandbox: { vi: 'Sandbox', en: 'Sandbox' },
  simulated: { vi: 'Mô phỏng', en: 'Simulated' },
} as const

export function SourceLabel({ source, detail }: { source: keyof typeof labels; detail?: string }) {
  const entry = labels[source] ?? labels.simulated
  const title = detail ? `${entry.en} · ${detail}` : entry.en
  return (
    <span className={`source-label source-label-${source}`} title={title}>
      <span className="source-label-dot" aria-hidden="true" />
      <strong>{entry.vi}</strong>
      {detail && <span className="source-label-detail"> · {detail}</span>}
    </span>
  )
}
