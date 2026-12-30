import { memo, type ComponentProps } from 'react'
import Content from 'react-markdown'
import remarkGfm from 'remark-gfm'

const remarkPlugins = [remarkGfm]

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function safeUrlTransform(url: string): string {
  const trimmed = url.trim()
  if (!trimmed) return ''
  // Reject control characters and backslashes so /\evil.com or embedded control tricks cannot slip through.
  if (trimmed.includes('\\') || hasControlChar(trimmed)) return ''
  if (trimmed.startsWith('#')) return trimmed
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || /^\/%5c/i.test(trimmed)) return ''
    try {
      const parsed = new URL(trimmed, 'https://papa.invalid')
      return parsed.origin === 'https://papa.invalid' ? trimmed : ''
    } catch {
      return ''
    }
  }
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : ''
  } catch {
    return ''
  }
}

const markdownComponents: ComponentProps<typeof Content>['components'] = {
  table: ({ node: _node, ...props }) => (
    <div className="answer-table" role="region" aria-label="Bảng trong câu trả lời" tabIndex={0}>
      <table {...props} />
    </div>
  ),
  a: ({ node: _node, href, children, ...props }) => {
    const safeHref = typeof href === 'string' ? safeUrlTransform(href) : ''
    if (!safeHref) return <span>{children}</span>
    const isExternal = safeHref.startsWith('http://') || safeHref.startsWith('https://')
    return (
      <a
        href={safeHref}
        {...(isExternal ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
        {...props}
      >
        {children}
      </a>
    )
  },
}

export const AssistantAnswer = memo(function AssistantAnswer({ text }: { text: string }) {
  return (
    <div className="assistant-answer">
      <Content
        remarkPlugins={remarkPlugins}
        urlTransform={safeUrlTransform}
        skipHtml
        disallowedElements={['img']}
        unwrapDisallowed
        components={markdownComponents}
      >
        {text}
      </Content>
    </div>
  )
})
