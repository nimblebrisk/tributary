import type { Attachment, FileChange, Task, Turn } from './types'

/**
 * Everything that can happen during a turn. The main process and the window both
 * apply these with `applyEvent`, so what is saved and what is shown cannot drift.
 */
export type RunEvent =
  | { type: 'planned'; tasks: Task[] }
  | { type: 'task'; id: string; patch: Partial<Omit<Task, 'id'>> }
  | { type: 'task-text'; id: string; text: string }
  | { type: 'activity'; id: string; text: string }
  | { type: 'changes'; changes: FileChange[] }
  | { type: 'leading'; name: string }
  | { type: 'merging' }
  | { type: 'answer-text'; text: string }
  | { type: 'answer-reset' }
  | { type: 'note'; text: string }
  | { type: 'tokens'; input: number; output: number; cost: number | null }
  | { type: 'finished'; status: 'done' | 'failed' | 'stopped'; error: string | null }

export function newTurn(id: string, prompt: string, leadName: string, now: number, folder: string | null = null, attachments: Attachment[] = []): Turn {
  return {
    id, prompt, leadName, folder, attachments, createdAt: now,
    status: 'planning', tasks: [], answer: '', error: null, notes: [], tokens: { input: 0, output: 0 }, cost: null,
    changes: [], changesStatus: 'proposed'
  }
}

export function applyEvent(turn: Turn, event: RunEvent): Turn {
  const editTask = (id: string, edit: (task: Task) => Task): Turn => ({
    ...turn,
    tasks: turn.tasks.map((task) => (task.id === id ? edit(task) : task))
  })
  switch (event.type) {
    case 'planned':
      return { ...turn, status: 'working', tasks: event.tasks }
    case 'task':
      return editTask(event.id, (task) => ({ ...task, ...event.patch }))
    case 'task-text':
      return editTask(event.id, (task) => ({ ...task, output: task.output + event.text }))
    case 'activity':
      return editTask(event.id, (task) => ({ ...task, activity: [...task.activity, event.text] }))
    case 'changes':
      return { ...turn, changes: event.changes }
    case 'leading':
      return { ...turn, leadName: event.name }
    case 'merging':
      return { ...turn, status: 'merging' }
    case 'answer-text':
      return { ...turn, answer: turn.answer + event.text }
    case 'answer-reset':
      return { ...turn, answer: '' }
    case 'note':
      return { ...turn, notes: [...turn.notes, event.text] }
    case 'tokens':
      return {
        ...turn,
        tokens: { input: turn.tokens.input + event.input, output: turn.tokens.output + event.output },
        cost: { dollars: (turn.cost?.dollars ?? 0) + (event.cost ?? 0), complete: (turn.cost?.complete ?? true) && event.cost !== null }
      }
    case 'finished':
      return { ...turn, status: event.status, error: event.error }
  }
}
