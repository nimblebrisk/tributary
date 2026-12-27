import { useLayoutEffect, useRef, useState } from 'react'
import { isActive, type Conversation as ConversationData, type Turn } from '@shared/types'
import { describeCheck, quoteProblem } from '../checks'
import { animate, Follower } from '../motion'
import { useApp } from '../state'
import { Changes } from './Changes'
import { Flow } from './Flow'
import { Markdown } from './Markdown'

export function Conversation({ conversation }: { conversation: ConversationData }) {
  const scroller = useRef<HTMLDivElement>(null)
  const follower = useRef<Follower>(null)
  const count = conversation.turns.length
  const seen = useRef(isNew(conversation.turns.at(-1)) ? count - 1 : count)

  useLayoutEffect(() => {
    const started = new Follower(scroller.current!)
    follower.current = started
    started.follow({ jump: true })
    return () => started.stop()
  }, [])

  // Keep the newest text in view, unless the reader has scrolled up.
  useLayoutEffect(() => {
    const sent = count > seen.current
    seen.current = count
    if (sent) launch(scroller.current!)
    follower.current?.follow({ restart: sent })
  }, [conversation, count])

  return (
    <div ref={scroller} className="scroller" onScroll={() => follower.current?.onScroll()}>
      <div className="column">
        {conversation.turns.map((turn) => <TurnView key={turn.id} turn={turn} />)}
      </div>
    </div>
  )
}

const isNew = (turn: Turn | undefined): boolean => turn?.status === 'planning' && turn.tasks.length === 0

/** Sends the newest message up out of the box it was typed in. */
function launch(scroller: HTMLElement): void {
  const message = scroller.querySelector('.turn:last-child > .prompt')
  const box = document.querySelector('.composer')
  if (!message || !box) return
  const distance = Math.max(0, box.getBoundingClientRect().top - message.getBoundingClientRect().top)
  animate(message, [{ translate: `0 ${distance}px`, scale: 0.7, opacity: 0 }, { opacity: 1, offset: 0.25 }, {}], 750, 'spring')
}

function TurnView({ turn }: { turn: Turn }) {
  const showTask = useApp((s) => s.showTask)
  // Only what happens while you watch is animated, not old conversations as you open them.
  const [live] = useState(() => isActive(turn))
  const only = turn.tasks.length === 1 ? turn.tasks[0]! : null
  const { input, output } = turn.tokens
  // With several tasks, their cards show how each check went, so only problems need repeating here.
  const checks = turn.tasks.filter(({ check }) => check && (check.status === 'concern' || (only && !['checking', 'fixing'].includes(check.status))))
  return (
    <article className="turn" data-live={live || undefined}>
      <p className="prompt">{turn.prompt}</p>

      {turn.status === 'planning' && <p className="status working">{turn.leadName} is deciding how to split this up</p>}
      {turn.tasks.length > 1 && <Flow turn={turn} />}
      {only && !turn.answer && isActive(turn) && <p className="status working">{only.memberName} is working{only.activity.length > 0 && `. ${only.activity.at(-1)}`}</p>}
      {turn.status === 'merging' && !turn.answer && <p className="status working">{turn.leadName} is combining the results</p>}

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
      {!isActive(turn) && input + output > 0 && (
        <p className="tokens">{(input + output).toLocaleString()} tokens</p>
      )}
    </article>
  )
}
