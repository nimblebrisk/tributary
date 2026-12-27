import { Check, Copy } from 'lucide-react'
import { memo, useRef, useState, type ComponentProps } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

function CodeBlock(props: ComponentProps<'pre'>) {
  const block = useRef<HTMLPreElement>(null)
  const [copied, setCopied] = useState(false)
  return (
    <div className="code-block">
      <pre ref={block}>{props.children}</pre>
      <button
        className="icon-button"
        aria-label="Copy code"
        onClick={() => {
          void navigator.clipboard.writeText(block.current?.innerText ?? '').then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          })
        }}
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </div>
  )
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre: CodeBlock,
          a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
          // Remote images could leak what's in a conversation, so show the description instead.
          img: ({ alt }) => <em>[image: {alt || 'no description'}]</em>
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
})
