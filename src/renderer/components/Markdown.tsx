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

interface Node { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Node[] }

/** Puts each word of the newest paragraph in its own element, so words can fade in as they arrive. */
const fadeWords = () => (page: Node): void => {
  const newest = page.children?.findLast((node) => node.type === 'element')
  if (newest) split(newest)
}

function split(node: Node): void {
  if (node.tagName === 'pre' || node.tagName === 'code') return
  node.children = node.children?.flatMap((child): Node[] => {
    if (child.type !== 'text') {
      split(child)
      return [child]
    }
    if (!child.value?.trim()) return [child]
    return child.value.match(/\s*\S+|\s+$/g)!.map((value) => ({ type: 'element', tagName: 'span', properties: { className: ['word'] }, children: [{ type: 'text', value }] }))
  })
}

/** `arriving` while the text is still being written. */
export const Markdown = memo(function Markdown({ text, arriving = false }: { text: string; arriving?: boolean }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={arriving ? [fadeWords] : []}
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
