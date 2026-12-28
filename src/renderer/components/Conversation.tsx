import { Check, Copy, Pencil, RotateCcw } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { formatCost } from '@shared/prices'
import { isActive, type Conversation as ConversationData, type Turn } from '@shared/types'
import { describeCheck, quoteProblem } from '../checks'
import { animate, Follower } from '../motion'
import { useApp, useBusy } from '../state'
import { SentFiles } from './Attachments'
import { Changes } from './Changes'
import { Elapsed } from './Elapsed'
import { Flow } from './Flow'
import { Markdown } from './Markdown'

export function Conversation({ conversation }: { conversation: ConversationData }) {
  const scroller = useRef<HTMLDivElement>(null)
  const follower = useRef<Follower>(null)
  const busy = useBusy()
  const newest = conversation.turns.at(-1)
  const count = conversation.turns.length
  const seen = useRef(isNew(newest) ? { id: undefined, count: count - 1 } : { id: newest?.id, count })

  useLayoutEffect(() => {
    const started = new Follower(scroller.current!)
    follower.current = started
    started.follow({ jump: true })
    return () => started.stop()
  }, [])

  // Keep the newest text in view, unless the reader has scrolled up.
  useLayoutEffect(() => {
    const sent = newest?.id !== seen.current.id
    // An edited or repeated message is already in its place.
    if (sent && count > seen.current.count) launch(scroller.current!)
    seen.current = { id: newest?.id, count }
    follower.current?.follow({ restart: sent })
  }, [conversation, newest?.id, count])

  return (
    <div ref={scroller} className="scroller" onScroll={() => follower.current?.onScroll()}>
      <div className="column">
        {conversation.turns.map((turn) => <TurnView key={turn.id} conversationId={conversation.id} turn={turn} busy={busy} />)}
      </div>
    </div>
  )
}

const isNew = (turn: Turn | undefined): boolean => turn?.status === 'planning' && turn.tasks.length === 0

/** Sends the newest message up out of the box it was typed in. */
function launch(scroller: HTMLElement): void {
  const message = scroller.querySelector('.turn:last-child > .prompt-row')
  const box = document.querySelector('.composer')
  if (!message || !box) return
  const distance = Math.max(0, box.getBoundingClientRect().top - message.getBoundingClientRect().top)
  animate(message, [{ translate: `0 ${distance}px`, scale: 0.7, opacity: 0 }, { opacity: 1, offset: 0.25 }, {}], 750, 'spring')
}

function TurnView({ conversationId, turn, busy }: { conversationId: string; turn: Turn; busy: boolean }) {
  const redo = useApp((s) => s.redo)
  const [editing, setEditing] = useState(false)
  const showTask = useApp((s) => s.showTask)
  // Only what happens while you watch is animated, not old conversations as you open them.
  const [live] = useState(() => isActive(turn))
  const only = turn.tasks.length === 1 ? turn.tasks[0]! : null
  const { input, output } = turn.tokens
  // With several tasks, their cards show how each check went, so only problems need repeating here.
  const checks = turn.tasks.filter(({ check }) => check && (check.status === 'concern' || (only && !['checking', 'fixing'].includes(check.status))))
  return (
    <article className="turn" data-live={live || undefined}>
      {turn.attachments.length > 0 && <SentFiles conversationId={conversationId} files={turn.attachments} />}
      {editing && !busy ? (
        <EditPrompt
          text={turn.prompt} onCancel={() => setEditing(false)}
          onSend={(text) => void redo(turn.id, text).then((sent) => { if (sent) setEditing(false) })}
        />
      ) : (
        <div className="prompt-row">
          {!busy && (
            <button className="icon-button quiet" onClick={() => setEditing(true)} aria-label="Edit this message" title="Edit"><Pencil size={14} /></button>
          )}
          <p className="prompt">{turn.prompt}</p>
        </div>
      )}

      {turn.status === 'planning' && <p className="status working">{turn.leadName} is deciding how to split this up<Elapsed key={turn.leadName} of={`${turn.id} plan ${turn.leadName}`} /></p>}
      {turn.tasks.length > 1 && <Flow turn={turn} />}
      {only && !turn.answer && isActive(turn) && <p className="status working">{only.memberName} is working<Elapsed key={only.memberId} of={`${turn.id} ${only.id} ${only.memberId}`} />{only.activity.length > 0 && `. ${only.activity.at(-1)}`}</p>}
      {turn.status === 'merging' && !turn.answer && <p className="status working">{turn.leadName} is combining the results<Elapsed key={turn.leadName} of={`${turn.id} merge ${turn.leadName}`} /></p>}

      {turn.answer && (
        <div className="answer">
          <Markdown text={turn.answer} arriving={isActive(turn)} />
          {only && (
            <button className="byline" onClick={() => showTask({ turnId: turn.id, taskId: only.id })}>
              <i style={{ background: only.color }} />
              {only.memberName}
              {only.handoffs.length > 0 && `, after ${only.handoffs.map((h) => h.memberName).join(' and ')} couldn’t`}
              {only.activity.length > 0 && `, ${only.activity.length} file ${only.activity.length === 1 ? 'step' : 'steps'}`}
            </button>
          )}
        </div>
      )}
      {only?.check && turn.answer && isActive(turn) && <p className="status working">{describeCheck(only)}</p>}
      {!isActive(turn) && checks.map((task) => (
        <p key={task.id} className={task.check!.status === 'concern' ? 'status problem' : 'status'}>
          {!only && `${task.title}: `}{describeCheck(task)} {quoteProblem(task.check!)} {task.check!.note}
        </p>
      ))}
      {!isActive(turn) && turn.changes.length > 0 && <Changes turn={turn} />}
      {turn.status === 'failed' && <p className="status problem">{turn.error}</p>}
      {turn.status === 'stopped' && <p className="status">Stopped.</p>}
      {[...turn.notes, ...(only?.notes ?? [])].map((note, i) => <p key={i} className="status">{note}</p>)}
      {!isActive(turn) && (
        <div className="turn-end">
          {turn.answer && <CopyAnswer text={turn.answer} />}
          {!busy && (
            <button className="icon-button quiet" onClick={() => void redo(turn.id, null)} aria-label="Try again" title="Try again"><RotateCcw size={14} /></button>
          )}
          {input + output > 0 && <span className="tokens">{(input + output).toLocaleString()} tokens{describeCost(turn.cost)}</span>}
        </div>
      )}
    </article>
  )
}

/** Nothing is said about an answer from before costs were counted, or one that was free. */
function describeCost(cost: Turn['cost']): string {
  if (!cost || (cost.dollars === 0 && cost.complete)) return ''
  if (cost.complete) return cost.dollars < 0.01 ? `, ${formatCost(cost.dollars)}` : `, about ${formatCost(cost.dollars)}`
  if (cost.dollars === 0) return ', cost unknown'
  return cost.dollars < 0.01 ? ', cost partly unknown' : `, at least ${formatCost(cost.dollars)}`
}

function CopyAnswer({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  const copy = (): void => void navigator.clipboard.writeText(text).then(() => {
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  })
  return (
    <button className="icon-button quiet" onClick={copy} aria-label="Copy answer" title="Copy">
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  )
}

function EditPrompt({ text, onCancel, onSend }: { text: string; onCancel: () => void; onSend: (text: string) => void }) {
  const [draft, setDraft] = useState(text)
  const wording = draft.trim()
  const send = (): void => { if (wording) onSend(wording) }
  return (
    <form className="prompt-edit" onSubmit={(event) => { event.preventDefault(); send() }}>
      <textarea
        autoFocus value={draft} aria-label="Edit your message"
        onFocus={(event) => event.target.setSelectionRange(text.length, text.length)}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            send()
          } else if (event.key === 'Escape') {
            event.stopPropagation()
            onCancel()
          }
        }}
      />
      <div>
        <button type="button" className="button small" onClick={onCancel}>Cancel</button>
        <button className="button primary small" disabled={!wording}>Send</button>
      </div>
    </form>
  )
}
