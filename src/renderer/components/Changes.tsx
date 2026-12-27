import { structuredPatch } from 'diff'
import { ChevronRight } from 'lucide-react'
import { Fragment, useMemo, useState } from 'react'
import type { ChangesStatus, FileChange, Turn } from '@shared/types'
import { Reveal } from '../motion'
import { useApp, useBusy } from '../state'

const HEADINGS: Record<ChangesStatus, string> = {
  proposed: 'Review', applied: 'Saved', undone: 'Undone', discarded: 'Discarded', carried: 'Continued below'
}

/** The file changes from one turn. Nothing is on disk until the user saves it here. */
export function Changes({ turn }: { turn: Turn }) {
  const settle = useApp((s) => s.settleChanges)
  const busy = useBusy()
  const [saving, setSaving] = useState(false)
  const { changes, changesStatus: status } = turn

  const run = async (action: Parameters<typeof settle>[1]): Promise<void> => {
    setSaving(true)
    await settle(turn.id, action)
    setSaving(false)
  }
  const disabled = busy || saving
  return (
    <section className="changes" aria-label="File changes">
      <header>
        <h3 key={status}>
          {status === 'applied' && <svg className="tick" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="10" /><path d="M5.8 10.4 8.8 13.3 14.3 7" pathLength={1} /></svg>}
          {HEADINGS[status]}: {changes.length} {changes.length === 1 ? 'file' : 'files'}
        </h3>
        {status === 'proposed' && <button className="button small" disabled={disabled} onClick={() => void run('discardChanges')}>Discard</button>}
        {status === 'proposed' && <button className="button small primary" disabled={disabled} onClick={() => void run('applyChanges')}>Save to folder</button>}
        {status === 'applied' && <button className="button small" disabled={disabled} onClick={() => void run('undoChanges')}>Undo</button>}
        {status === 'undone' && <button className="button small" disabled={disabled} onClick={() => void run('applyChanges')}>Save again</button>}
      </header>
      <ul>
        {changes.map((change) => <File key={change.path} change={change} startOpen={status === 'proposed' && changes.length === 1} />)}
      </ul>
    </section>
  )
}

function File({ change, startOpen }: { change: FileChange; startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen)
  const hunks = useMemo(
    () => structuredPatch(change.path, change.path, change.before ?? '', change.after, '', '', { context: 3 }).hunks,
    [change]
  )
  const count = (sign: string): number => hunks.reduce((sum, h) => sum + h.lines.filter((line) => line.startsWith(sign)).length, 0)
  return (
    <li>
      <button className="file" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={15} />
        <span>{change.path}{change.before === null && <em className="muted"> new</em>}</span>
        <span className="added">+{count('+')}</span>
        <span className="removed">−{count('-')}</span>
      </button>
      <Reveal>{open && (
        <div className="diff" tabIndex={0} aria-label={`Differences in ${change.path}`}>
          <div>
            {hunks.map((hunk, i) => (
              <Fragment key={i}>
                {(i > 0 || hunk.oldStart > 1) && <p className="gap">⋯ line {hunk.newStart}</p>}
                {hunk.lines.map((line, j) => <p key={j} data-kind={line[0]}>{line.replace(/\r$/, '')}</p>)}
              </Fragment>
            ))}
          </div>
        </div>
      )}</Reveal>
    </li>
  )
}
