import type { ReactNode } from 'react'

export function CaseLayout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="page-main narrow">
      <a className="case-back" href="/hop-thu">
        ← Về Hộp thư
      </a>
      <h1>{title}</h1>
      {children}
    </div>
  )
}
