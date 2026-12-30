import { memo, type ComponentProps } from 'react'
import Content from 'react-markdown'
import remarkGfm from 'remark-gfm'

const remarkPlugins = [remarkGfm]

function safeUrlTransform(url: string): string {
  const trimmed = url.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed
  if (trimmed.startsWith('#')) return trimmed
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

export const AssistantAnswer = memo(function AssistantAnswer({
  text,
  streaming = false,
}: {
  text: string
  streaming?: boolean
}) {
  return (
    <div className={streaming ? 'assistant-answer assistant-answer-streaming' : 'assistant-answer'}>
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
