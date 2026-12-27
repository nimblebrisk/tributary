import { ArrowUp, Folder, FolderPlus, Square, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { staysLocal } from '@shared/providers'
import { useLens } from '../lens'
import { useApp, useBusy } from '../state'

export function Composer() {
  const [text, setText] = useState('')
  const { settings, current, folder, send, stop, showTeam, chooseFolder, removeFolder } = useApp()
  const busy = useBusy()
  const lens = useLens<HTMLFormElement>({ radius: 28, rim: 26, bend: 44, blur: 2 })
  const input = useRef<HTMLTextAreaElement>(null)
  const hasTeam = settings.members.length > 0

  useLayoutEffect(() => {
    const box = input.current
    if (!box) return
    box.style.height = '0'
    box.style.height = `${Math.min(box.scrollHeight, 220)}px`
  }, [text])

  const submit = async (): Promise<void> => {
    const prompt = text.trim()
    if (!prompt || busy || !hasTeam) return
    setText('')
    if (!(await send(prompt))) setText(prompt)
  }

  return (
    <form ref={lens} className="glass composer" onSubmit={(event) => { event.preventDefault(); void submit() }}>
      {folder && (
        <div className="attached">
          <span className="chip" title={folder}>
            <Folder size={14} />
            <span>{folder.split(/[\\/]/).at(-1)}</span>
            <button type="button" onClick={removeFolder} disabled={busy} aria-label="Remove folder"><X size={13} /></button>
          </span>
          <span>{staysLocal(settings) ? 'Files stay on this computer.' : 'Files the AIs open may go to any provider on your team.'} You approve any changes.</span>
        </div>
      )}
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
      {busy ? (
        <button type="button" className="send" onClick={() => void stop()} aria-label="Stop"><Square size={14} fill="currentColor" /></button>
      ) : hasTeam ? (
        <button type="submit" className="send" disabled={!text.trim()} aria-label="Send"><ArrowUp size={19} /></button>
      ) : (
        <button type="button" className="button primary" onClick={() => showTeam(true)}>Connect an AI</button>
      )}
    </form>
  )
}
