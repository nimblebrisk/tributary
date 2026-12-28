import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { SKILL_INFO, type Task, type Turn } from '@shared/types'
import { CHECK_LABEL } from '../checks'
import { useApp } from '../state'
import { Elapsed } from './Elapsed'

interface Stream {
  key: string
  path: string
  color: string
  state: 'waiting' | 'working' | 'done' | 'broken'
}

const STATUS: Record<Task['status'], string> = {
  waiting: 'Waiting', working: 'Working', done: 'Done', failed: 'Couldn’t finish', skipped: 'Skipped', stopped: 'Stopped'
}

function statusOf({ status, check }: Task): string {
  return check && (status === 'working' || status === 'done') ? CHECK_LABEL[check.status] : STATUS[status]
}

function nowOf({ status, check, activity, skill }: Task): string {
  if (status === 'working' && check?.status === 'checking') return check.memberName
  return (status === 'working' && activity.at(-1)) || SKILL_INFO[skill].label
}

/** Groups tasks into rows, so each one sits below everything it depends on. */
function toRows(tasks: Task[]): Task[][] {
  const depth = new Map<string, number>()
  for (const task of tasks) depth.set(task.id, Math.max(-1, ...task.dependsOn.map((id) => depth.get(id) ?? -1)) + 1)
  const rows: Task[][] = []
  for (const task of tasks) (rows[depth.get(task.id)!] ??= []).push(task)
  return rows
}

function curve(x1: number, y1: number, x2: number, y2: number): string {
  const middle = (y1 + y2) / 2
  return `M${x1} ${y1} C${x1} ${middle} ${x2} ${middle} ${x2} ${y2}`
}

/** The request splitting into streams, one per task, and joining again into the answer. */
export function Flow({ turn }: { turn: Turn }) {
  const board = useRef<HTMLDivElement>(null)
  const cards = useRef(new Map<string, HTMLElement>())
  const [streams, setStreams] = useState<Stream[]>([])
  const { openTask, showTask } = useApp()
  const { tasks } = turn
  const rows = useMemo(() => toRows(tasks), [tasks])
  const shape = tasks.map((task) => `${task.id}:${task.status}:${task.color}`).join()

  useLayoutEffect(() => {
    const box = board.current
    if (!box) return
    const measure = (): void => {
      const centre = box.offsetWidth / 2
      const at = (id: string) => {
        const card = cards.current.get(id)!
        return { x: card.offsetLeft + card.offsetWidth / 2, top: card.offsetTop, bottom: card.offsetTop + card.offsetHeight }
      }
      const into = (task: Task): Stream['state'] =>
        task.status === 'waiting' ? 'waiting' : task.status === 'working' ? 'working' : task.status === 'done' ? 'done' : 'broken'
      const next: Stream[] = []
      for (const task of tasks) {
        const place = at(task.id)
        if (task.dependsOn.length === 0) {
          next.push({ key: `in-${task.id}`, path: curve(centre, 0, place.x, place.top), color: task.color, state: into(task) })
        }
        for (const id of task.dependsOn) {
          const from = tasks.find((other) => other.id === id)!
          const start = at(id)
          next.push({ key: `${id}-${task.id}`, path: curve(start.x, start.bottom, place.x, place.top), color: from.color, state: into(task) })
        }
        if (!tasks.some((other) => other.dependsOn.includes(task.id))) {
          const state = task.status === 'done' ? (turn.status === 'merging' ? 'working' : 'done') : task.status === 'waiting' || task.status === 'working' ? 'waiting' : 'broken'
          next.push({ key: `out-${task.id}`, path: curve(place.x, place.bottom, centre, box.offsetHeight), color: task.color, state })
        }
      }
      setStreams(next)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    return () => observer.disconnect()
    // `shape` changes exactly when something that affects the streams does.
  }, [shape, turn.status])

  return (
    <div ref={board} className="flow">
      <svg className="streams" aria-hidden="true">
        {streams.map((s) => <path key={s.key} d={s.path} stroke={s.color} data-state={s.state} />)}
        {streams.filter((s) => s.state === 'working').flatMap((s) => [0, 1, 2].map((i) => (
          <circle key={`${s.key}-${i}`} className="drop" r={3} style={{ offsetPath: `path("${s.path}")`, fill: s.color, stroke: s.color, '--i': i } as React.CSSProperties} />
        )))}
      </svg>
      {rows.map((row, i) => (
        <div key={i} className="flow-row">
          {row.map((task, j) => (
            <button
              key={task.id}
              ref={(node) => {
                if (node) cards.current.set(task.id, node)
                else cards.current.delete(task.id)
              }}
              className="card"
              data-status={task.status}
              data-check={task.check?.status}
              data-open={openTask?.turnId === turn.id && openTask.taskId === task.id}
              style={{ '--ink': task.color, '--order': i * 2 + j } as React.CSSProperties}
              onClick={() => showTask({ turnId: turn.id, taskId: task.id })}
            >
              <span className="card-title">{task.title}</span>
              <span className="card-member" title={task.memberName}><i /><span>{task.memberName}</span></span>
              <span className="card-foot">
                <span key={nowOf(task)} className="card-now">{nowOf(task)}</span>
                <span key={statusOf(task)} className="card-status">
                  {statusOf(task)}
                  {task.status === 'working' && !task.check && !task.output && <Elapsed key={task.memberId} of={`${turn.id} ${task.id} ${task.memberId}`} />}
                </span>
              </span>
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}
