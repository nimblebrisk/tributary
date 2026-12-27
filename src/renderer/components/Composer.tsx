import { ArrowUp, Folder, FolderPlus, Square, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { staysLocal } from '@shared/providers'
import { useLens } from '../lens'
import { Reveal } from '../motion'
import { useApp, useBusy } from '../state'

export function Composer() {
  const [text, setText] = useState('')
  const { settings, current, folder, send, stop, showTeam, chooseFolder, removeFolder } = useApp()
  const busy = useBusy()
  const lens = useLens<HTMLFormElement>({ radius: 28, rim: 26, bend: 44, blur: 2 })
  const input = useRef<HTMLTextAreaElement>(null)
  const hasTeam = settings.members.length > 0
  const colors = [...new Set(settings.members.map((m) => m.color))]
  const aura = [...colors, colors[0] ?? 'transparent'].join(', ')

  useLayoutEffect(() => {
    const box = input.current
    if (!box) return
    // Measure with the animation off, then grow from the old height to the new one.
    const before = box.style.height
    box.style.transition = 'none'
    box.style.height = '0'
    const after = `${Math.min(box.scrollHeight, 220)}px`
    box.style.height = before || after
    void box.offsetHeight
    box.style.transition = ''
    box.style.height = after
  }, [text])

  const submit = async (): Promise<void> => {
    const prompt = text.trim()
    if (!prompt || busy || !hasTeam) return
    setText('')
    if (!(await send(prompt))) setText(prompt)
  }

  return (
    <form ref={lens} className="glass composer" data-busy={busy || undefined} onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <span className="aura" style={{ '--colors': aura } as React.CSSProperties} />
      <Reveal>{folder && (
        <div className="attached">
          <span className="chip" title={folder}>
            <Folder size={14} />
            <span>{folder.split(/[\\/]/).at(-1)}</span>
            <button type="button" onClick={removeFolder} disabled={busy} aria-label="Remove folder"><X size={13} /></button>
          </span>
          <span>{staysLocal(settings) ? 'Files stay on this computer.' : 'Files the AIs open may go to any provider on your team.'} You approve any changes.</span>
        </div>
      )}</Reveal>
      {hasTeam && !folder && (
        <button type="button" className="icon-button attach" onClick={() => void chooseFolder()} disabled={busy} aria-label="Attach a folder" title="Attach a folder">
          <FolderPlus size={19} />
        </button>
      )}
      <textarea
        ref={input}
        rows={1}
        autoFocus
        value={text}
        placeholder={current ? 'Ask a follow-up' : 'What are you working on?'}
        aria-label="Message"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void submit()
          }
        }}
      />
      {busy || hasTeam ? (
        <button
          type={busy ? 'button' : 'submit'} className="send" disabled={!busy && !text.trim()} aria-label={busy ? 'Stop' : 'Send'}
          onClick={busy ? () => void stop() : undefined}
        >
          <ArrowUp size={19} data-shown={!busy} />
          <Square size={14} fill="currentColor" data-shown={busy} />
        </button>
      ) : (
        <button type="button" className="button primary" onClick={() => showTeam(true)}>Connect an AI</button>
      )}
    </form>
  )
}
