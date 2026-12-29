import { memo, type ComponentProps } from 'react'
import Content from 'react-markdown'
import remarkGfm from 'remark-gfm'

const remarkPlugins = [remarkGfm]
const markdownComponents: ComponentProps<typeof Content>['components'] = {
  table: ({ node: _node, ...props }) => (
    <div className="answer-table" role="region" aria-label="Bảng trong câu trả lời" tabIndex={0}>
      <table {...props} />
    </div>
  ),
}

export const AssistantAnswer = memo(function AssistantAnswer({
  text,
  streaming = false,
}: {
  text: string
  streaming?: boolean
}) {
  return (
    <div className="assistant-answer">
      {streaming ? (
        <p>{text}</p>
      ) : (
        <Content
          remarkPlugins={remarkPlugins}
          skipHtml
          disallowedElements={['img']}
          unwrapDisallowed
          components={markdownComponents}
        >
          {text}
        </Content>
      )}
    </div>
  )
})
