import { useEffect, useLayoutEffect, useRef } from 'react'
import { isActive, type Conversation as ConversationData, type Turn } from '@shared/types'
import { describeCheck, quoteProblem } from '../checks'
import { useApp } from '../state'
import { Changes } from './Changes'
import { Flow } from './Flow'
import { Markdown } from './Markdown'

export function Conversation({ conversation }: { conversation: ConversationData }) {
  const scroller = useRef<HTMLDivElement>(null)
  const following = useRef(true)

  // Keep the newest text in view, unless the reader has scrolled up.
  useLayoutEffect(() => {
    const box = scroller.current
    if (box && following.current) box.scrollTop = box.scrollHeight
  }, [conversation])

  useEffect(() => {
    following.current = true
  }, [conversation.turns.length])

  return (
    <div
      ref={scroller}
      className="scroller"
      onScroll={({ currentTarget: box }) => {
        following.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80
      }}
    >
      <div className="column">
        {conversation.turns.map((turn) => <TurnView key={turn.id} turn={turn} />)}
      </div>
    </div>
  )
}

function TurnView({ turn }: { turn: Turn }) {
  const showTask = useApp((s) => s.showTask)
  const only = turn.tasks.length === 1 ? turn.tasks[0]! : null
  const { input, output } = turn.tokens
  // With several tasks, their cards show how each check went, so only problems need repeating here.
  const checks = turn.tasks.filter(({ check }) => check && (check.status === 'concern' || (only && !['checking', 'fixing'].includes(check.status))))
  return (
    <article className="turn">
      <p className="prompt">{turn.prompt}</p>

      {turn.status === 'planning' && <p className="status working">{turn.leadName} is deciding how to split this up</p>}
      {turn.tasks.length > 1 && <Flow turn={turn} />}
      {only && !turn.answer && isActive(turn) && <p className="status working">{only.memberName} is working{only.activity.length > 0 && `. ${only.activity.at(-1)}`}</p>}
      {turn.status === 'merging' && !turn.answer && <p className="status working">{turn.leadName} is combining the results</p>}

      {turn.answer && (
        <div className="answer">
          <Markdown text={turn.answer} />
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
