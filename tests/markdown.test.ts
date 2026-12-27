import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Markdown } from '../src/renderer/components/Markdown'

const html = (text: string, arriving: boolean): string => renderToStaticMarkup(createElement(Markdown, { text, arriving }))

describe('text that’s still arriving', () => {
  it('looks the same as finished text, apart from the elements that fade words in', () => {
    for (const text of [
      'One  two\nthree', '# Title\n\nSome **bold words** and `inline code  here`.', '- first item\n- [ ] a [link to it](https://example.com)',
      '| a | b |\n| - | - |\n| one two | 3 |', '```ts\nconst  a = 1\n```', '> quoted text\n\nÆrlig talt, 日本語 👋', ' ', ''
    ]) {
      expect(html(text, true).replace(/<span class="word">(.*?)<\/span>/gs, '$1'), text).toBe(html(text, false))
    }
  })
  it('only splits the newest paragraph, and never code', () => {
    expect(html('Old words.\n\nNew words.', true)).toContain('<p>Old words.</p>\n<p><span class="word">New</span><span class="word"> words.</span></p>')
    expect(html('```\nlet a\n```', true)).not.toContain('class="word"')
  })
})
