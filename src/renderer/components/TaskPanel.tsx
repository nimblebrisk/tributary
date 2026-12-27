import { X } from 'lucide-react'
import type { Task } from '@shared/types'
import { describeCheck } from '../checks'
import { useLens } from '../lens'
import { Presence } from '../motion'
import { useApp } from '../state'
import { Markdown } from './Markdown'

/** Slides in with everything about one task: who did it, why them, and what they wrote. */
export function TaskPanel() {
  const { openTask, current } = useApp()
  const turn = current?.turns.find((t) => t.id === openTask?.turnId)
  const task = turn?.tasks.find((t) => t.id === openTask?.taskId)
  return <Presence>{task && <Details task={task} />}</Presence>
}

function Details({ task }: { task: Task }) {
  const showTask = useApp((s) => s.showTask)
  // A task that is the whole job writes straight into the answer, so there's nothing to repeat here.
  const answeredDirectly = task.status === 'done' && !task.output
  const lens = useLens<HTMLElement>({ radius: 26, rim: 28, bend: 46, blur: 5 })
  return (
    <aside ref={lens} className="glass task-panel" aria-label={task.title}>
      <header>
        <h2 key={task.id}>{task.title}</h2>
        <button className="icon-button" autoFocus onClick={() => showTask(null)} aria-label="Close"><X size={18} /></button>
      </header>
      <div key={task.id} className="task-body">
        <p className="who"><i style={{ background: task.color }} />{task.memberName}</p>
        <p className="muted">
          {task.handoffs.length > 0 && task.status === 'done' ? 'Took over after the first choice couldn’t finish.' : task.reason}
        </p>
        {task.handoffs.map((h, i) => <p key={i} className="status problem">{h.memberName}: {h.error}</p>)}
        {task.status === 'skipped' && <p className="status problem">{task.error}</p>}
        {task.notes.map((note, i) => <p key={i} className="status">{note}</p>)}
        <h3>What it was asked</h3>
        <p>{task.instructions}</p>
        {task.activity.length > 0 && (
          <>
            <h3>What it did</h3>
            <ol className="activity">{task.activity.map((step, i) => <li key={i}>{step}</li>)}</ol>
          </>
        )}
        {task.check && (
          <>
            <h3>Check</h3>
            <p>{describeCheck(task)}</p>
            {task.check.problem && <blockquote className="found">{task.check.problem}</blockquote>}
            {task.check.note && <p className="status">{task.check.note}</p>}
          </>
        )}
        {!answeredDirectly && <h3>Result</h3>}
        {answeredDirectly ? null : task.output ? <Markdown text={task.output} /> : (
          <p className="muted">{task.status === 'working' ? 'Thinking…' : task.status === 'waiting' ? 'Not started yet.' : 'No result.'}</p>
        )}
      </div>
    </aside>
  )
}
