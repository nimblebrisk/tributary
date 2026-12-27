import { ArrowUp, Folder, FolderPlus, Paperclip, Square, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { staysLocal } from '@shared/providers'
import { useLens } from '../lens'
import { Reveal } from '../motion'
import { useApp, useBusy } from '../state'
import { PendingFiles } from './Attachments'

export function Composer() {
  const [text, setText] = useState('')
  const { settings, current, folder, files } = useApp()
  const { send, stop, showTeam, chooseFolder, removeFolder, addFiles, removeFile } = useApp()
  const hasTeam = settings.members.length > 0
  const picker = useRef<HTMLInputElement>(null)
  const dropping = useDrop(hasTeam ? addFiles : null)
  const busy = useBusy()
  const lens = useLens<HTMLFormElement>({ radius: 28, rim: 26, bend: 44, blur: 2 })
  const input = useRef<HTMLTextAreaElement>(null)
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
    // The measured height is rounded, which can leave a scrollbar for a fraction of a pixel.
    box.style.overflowY = box.scrollHeight > 220 ? 'auto' : 'hidden'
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
    <form ref={lens} className="glass composer" data-busy={busy || undefined} data-dropping={dropping || undefined} onSubmit={(event) => { event.preventDefault(); void submit() }}>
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
      <Reveal>{files.length > 0 && <PendingFiles files={files} onRemove={removeFile} />}</Reveal>
      {hasTeam && (
        <div className="attach">
          <button type="button" className="icon-button" onClick={() => picker.current?.click()} aria-label="Attach files" title="Attach images or text files">
            <Paperclip size={18} />
          </button>
          {!folder && (
            <button type="button" className="icon-button" onClick={() => void chooseFolder()} disabled={busy} aria-label="Attach a folder" title="Attach a folder">
              <FolderPlus size={19} />
            </button>
          )}
          <input
            ref={picker} type="file" multiple hidden
            onChange={(event) => {
              void addFiles([...event.target.files!])
              event.target.value = '' // So the same file can be picked again.
            }}
          />
        </div>
      )}
      <textarea
        ref={input}
        rows={1}
        autoFocus
        value={text}
        placeholder={current ? 'Ask a follow-up' : 'What are you working on?'}
        aria-label="Message"
        onChange={(event) => setText(event.target.value)}
        onPaste={(event) => {
          const pasted = [...event.clipboardData.files]
          // Copied text can bring a picture of itself along. The text is what was meant.
          if (pasted.length === 0 || event.clipboardData.types.includes('text/plain')) return
          event.preventDefault()
          void addFiles(pasted)
        }}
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

/** Takes files dropped anywhere in the window. Returns whether some are being held over it. */
function useDrop(onDrop: ((files: File[]) => void) | null): boolean {
  const [over, setOver] = useState(false)
  useEffect(() => {
    if (!onDrop) return
    const hasFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') ?? false
    const onDragOver = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      setOver(true)
    }
    const onDragLeave = (event: DragEvent): void => { if (!event.relatedTarget) setOver(false) }
    const onDropped = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      setOver(false)
      onDrop([...event.dataTransfer!.files])
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDropped)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDropped)
    }
  }, [onDrop])
  return over
}
