import { applyEvent, type RunEvent } from '@shared/run'
import type { Member, Task, Turn } from '@shared/types'
import type { Draft } from '../files/draft'
import { fileTools } from '../files/tools'
import { ProviderError, type ChatMessage, type Checkout, type GenerateRequest, type GenerateResult } from '../providers/types'
import { parsePlan, PlanSchema } from './plan'
import { DIRECT_SYSTEM, filesNote, MERGE_SYSTEM, mergePrompt, PLAN_SYSTEM, planFilesNote, TASK_SYSTEM, taskPrompt } from './prompts'
import { assign, rank, type PlannedTask } from './route'

export type Generate = (member: Member, request: Omit<GenerateRequest, 'model' | 'maxOutput'>) => Promise<GenerateResult>

export interface RunOptions {
  turn: Turn
  /** Earlier turns of the conversation, oldest first. */
  history: Turn[]
  members: Member[]
  lead: Member
  maxParallel: number
  /** The working copy of the attached folder, if there is one. */
  draft?: Draft | undefined
  /** Makes a private copy of the draft for an agent to work in. */
  checkOut?: ((task: string) => Promise<Checkout>) | undefined
  generate: Generate
  emit: (event: RunEvent) => void
  signal: AbortSignal
}

const MAX_ATTEMPTS = 3

/** Plans a request, runs its tasks across the team, and writes the final answer. Never throws. */
export async function runTurn(options: RunOptions): Promise<Turn> {
  const { members, lead, signal, generate, draft } = options
  let turn = options.turn
  const emit = (event: RunEvent): void => {
    turn = applyEvent(turn, event)
    options.emit(event)
  }
  const getTask = (id: string): Task => turn.tasks.find((task) => task.id === id)!
  const history = toMessages(options.history)
  const aboutFiles = draft ? filesNote(options.history.at(-1)) : ''

  const finish = (status: 'done' | 'failed' | 'stopped', error: string | null): void => {
    if (draft) emit({ type: 'changes', changes: draft.changes() })
    emit({ type: 'finished', status, error })
  }

  const call: Generate = async (member, request) => {
    const result = await generate(member, request)
    emit({ type: 'tokens', ...result.tokens })
    return result
  }

  async function plan(): Promise<PlannedTask[]> {
    const whole: PlannedTask = { id: 'answer', title: 'Answer', skill: 'knowledge', instructions: turn.prompt, dependsOn: [] }
    // With one member there is nobody to share with, so skip the extra call.
    if (members.length === 1) return [whole]
    try {
      const result = await call(lead, {
        system: PLAN_SYSTEM + (draft ? planFilesNote((await draft.paths()).paths) : ''),
        messages: [...history, { role: 'user', content: turn.prompt }],
        schema: { name: 'plan', shape: PlanSchema },
        signal
      })
      const planned = parsePlan(result.text)
      if (planned) return planned
      emit({ type: 'note', text: `${lead.name} couldn't split this up, so one AI answered it whole.` })
    } catch (error) {
      if (signal.aborted) throw error
      emit({ type: 'note', text: `This wasn't split up. ${messageOf(error)}` })
    }
    return [whole]
  }

  /**
   * Runs one task, handing it to the next-best member if the first one fails.
   * `direct` means this task is the whole job, so its text is the final answer.
   */
  async function work(id: string, direct: boolean): Promise<void> {
    const task = getTask(id)
    const load = new Map(members.map((m) => [m.id, turn.tasks.filter((t) => t.memberId === m.id).length]))
    const assigned = members.find((member) => member.id === task.memberId)!
    const others = rank(task.skill, members, load).filter((member) => member.id !== assigned.id)
    const inputs = task.dependsOn.map(getTask)
    const onActivity = (text: string): void => emit({ type: 'activity', id, text })

    for (const member of [assigned, ...others].slice(0, MAX_ATTEMPTS)) {
      emit({
        type: 'task', id,
        patch: { status: 'working', memberId: member.id, memberName: member.name, color: member.color, output: '', activity: [] }
      })
      if (direct) emit({ type: 'answer-reset' })
      try {
        const result = await call(member, {
          system: (direct ? DIRECT_SYSTEM : TASK_SYSTEM) + aboutFiles,
          ...(draft && { tools: fileTools(draft, id, onActivity), onActivity }),
          ...(options.checkOut && { checkOut: () => options.checkOut!(id) }),
          messages: [...history, { role: 'user', content: direct ? turn.prompt : taskPrompt(turn.prompt, task, inputs, turn.tasks) }],
          onText: (text) => emit(direct ? { type: 'answer-text', text } : { type: 'task-text', id, text }),
          signal
        })
        if (!result.text.trim()) {
          // Some models stop as soon as the files are done, without saying so.
          const changed = draft?.changedBy(id) ?? []
          if (changed.length === 0) throw new ProviderError('other', `${member.name} sent back an empty reply.`)
          const text = `Changed ${changed.join(', ')}.`
          emit(direct ? { type: 'answer-text', text } : { type: 'task-text', id, text })
        }
        const notes = [
          ...(result.truncated ? [`${member.name} hit its length limit, so this may be cut short.`] : []),
          ...(result.notes ?? []),
          ...(result.servedBy ? [`Answered by ${result.servedBy} after ${member.name} declined.`] : [])
        ]
        emit({ type: 'task', id, patch: { status: 'done', notes } })
        return
      } catch (error) {
        draft?.rollback(id)
        if (signal.aborted) throw error
        const message = messageOf(error)
        const handoffs = [...getTask(id).handoffs, { memberName: member.name, error: message }]
        emit({ type: 'task', id, patch: { status: 'failed', error: message, handoffs } })
        if (error instanceof ProviderError && !error.canHandOff) return
      }
    }
  }

  async function workThroughTasks(): Promise<void> {
    const running = new Map<string, Promise<void>>()
    try {
      for (;;) {
        for (const task of turn.tasks) {
          if (task.status !== 'waiting' || running.has(task.id)) continue
          const needs = task.dependsOn.map((id) => getTask(id).status)
          if (needs.some((status) => status === 'failed' || status === 'skipped')) {
            emit({ type: 'task', id: task.id, patch: { status: 'skipped', error: 'A step this one needed didn’t finish.' } })
          } else if (needs.every((status) => status === 'done') && running.size < options.maxParallel) {
            running.set(task.id, work(task.id, false).finally(() => running.delete(task.id)))
          }
        }
        if (running.size > 0) await Promise.race(running.values())
        else if (!turn.tasks.some((task) => task.status === 'waiting')) return
      }
    } finally {
      await Promise.allSettled(running.values())
    }
  }

  async function merge(): Promise<void> {
    emit({ type: 'merging' })
    try {
      const result = await call(lead, {
        system: MERGE_SYSTEM,
        messages: [...history, { role: 'user', content: mergePrompt(turn.prompt, turn.tasks, draft?.changes() ?? []) }],
        onText: (text) => emit({ type: 'answer-text', text }),
        signal
      })
      if (!result.text.trim()) throw new ProviderError('other', `${lead.name} sent back an empty reply.`)
      if (result.truncated) emit({ type: 'note', text: `${lead.name} hit its length limit, so the answer may be cut short.` })
    } catch (error) {
      if (signal.aborted) throw error
      // The team's work is still good, so show it rather than losing it.
      emit({ type: 'answer-reset' })
      emit({ type: 'note', text: `The results below are uncombined. ${messageOf(error)}` })
      const done = turn.tasks.filter((task) => task.status === 'done')
      emit({ type: 'answer-text', text: done.map((task) => `## ${task.title}\n\n${task.output}`).join('\n\n') })
    }
  }

  try {
    const planned = await plan()
    signal.throwIfAborted()
    emit({ type: 'planned', tasks: assign(planned, members) })

    const [only] = turn.tasks
    if (turn.tasks.length === 1 && only) await work(only.id, true)
    else await workThroughTasks()

    if (!turn.tasks.some((task) => task.status === 'done')) {
      const cause = turn.tasks.find((task) => task.status === 'failed')?.error
      finish('failed', cause ?? 'None of the steps could be completed.')
      return turn
    }
    if (turn.tasks.length > 1) await merge()
    finish('done', null)
  } catch (error) {
    for (const task of turn.tasks) {
      if (task.status === 'waiting' || task.status === 'working') {
        emit({ type: 'task', id: task.id, patch: { status: 'stopped' } })
      }
    }
    if (signal.aborted) finish('stopped', null)
    else finish('failed', messageOf(error))
  }
  return turn
}

function toMessages(history: Turn[]): ChatMessage[] {
  return history
    .filter((turn) => turn.status === 'done' && turn.answer.trim())
    .flatMap((turn) => [
      { role: 'user' as const, content: turn.prompt },
      { role: 'assistant' as const, content: turn.answer }
    ])
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
