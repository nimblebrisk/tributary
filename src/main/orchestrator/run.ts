import { applyEvent, type RunEvent } from '@shared/run'
import type { Check, Member, Task, Turn } from '@shared/types'
import type { AttachedFile } from '../files/attachments'
import type { Draft } from '../files/draft'
import { fileTools } from '../files/tools'
import { ProviderError, withoutImages, type ChatMessage, type Checkout, type GenerateRequest, type GenerateResult, type ImageFile } from '../providers/types'
import { checkersFor, noCheckerNote, parseVerdict, VerdictSchema } from './check'
import { parsePlan, PlanSchema } from './plan'
import { CHECK_SYSTEM, checkPrompt, DIRECT_SYSTEM, filesNote, fixPrompt, MERGE_SYSTEM, mergePrompt, PLAN_SYSTEM, planFilesNote, planPrompt, REPLAN_PROMPT, TASK_SYSTEM, taskPrompt } from './prompts'
import { assign, rank, type PlannedTask } from './route'

export type Generate = (member: Member, request: Omit<GenerateRequest, 'model' | 'maxOutput'>) => Promise<GenerateResult>

export interface RunOptions {
  turn: Turn
  /** Earlier turns of the conversation, oldest first. */
  history: Turn[]
  members: Member[]
  /** Who was picked from, if it wasn't the whole team. See `assign`. */
  among?: string
  lead: Member
  /** What's in the files attached to this turn and earlier ones, by id. */
  files?: Map<string, AttachedFile>
  maxParallel: number
  /** Have a second member check tasks that change files. */
  checkWork?: boolean
  /** The working copy of the attached folder, if there is one. */
  draft?: Draft | undefined
  /** Makes a private copy of the draft for an agent to work in. */
  checkOut?: ((task: string) => Promise<Checkout>) | undefined
  generate: Generate
  emit: (event: RunEvent) => void
  signal: AbortSignal
}

const MAX_ATTEMPTS = 3
/** How many members to ask for a check, if the first can't give one. */
const MAX_CHECKERS = 2
/** Characters of encoded images to send with a request. Beyond this, the oldest are left out. */
const MAX_IMAGES = 20_000_000

/** Plans a request, runs its tasks across the team, and writes the final answer. Never throws. */
export async function runTurn(options: RunOptions): Promise<Turn> {
  const { members, lead, signal, generate, draft } = options
  let turn = options.turn
  const emit = (event: RunEvent): void => {
    turn = applyEvent(turn, event)
    options.emit(event)
  }
  const getTask = (id: string): Task => turn.tasks.find((task) => task.id === id)!
  const { history, request, images } = toMessages(options.history, turn, options.files ?? new Map())
  const fromUser = (content: string): ChatMessage => ({ role: 'user', content, ...(images.length > 0 && { images }) })
  const aboutFiles = draft ? filesNote(options.history.at(-1)) : ''

  const finish = (status: 'done' | 'failed' | 'stopped', error: string | null): void => {
    if (draft) emit({ type: 'changes', changes: draft.changes() })
    emit({ type: 'finished', status, error })
  }

  const call: Generate = async (member, request) => {
    const messages = member.images === false ? withoutImages(request.messages) : request.messages
    return generate(member, {
      ...request, messages,
      onUsage: ({ input, output, cost = null }) => emit({ type: 'tokens', input, output, cost })
    })
  }

  async function plan(): Promise<PlannedTask[]> {
    const whole: PlannedTask = { id: 'answer', title: 'Answer', skill: 'knowledge', instructions: turn.prompt, dependsOn: [] }
    // With one member there is nobody to share with, so skip the extra call.
    if (members.length === 1) return [whole]
    const system = PLAN_SYSTEM + (draft ? planFilesNote((await draft.paths()).paths) : '')
    const ask = async (planner: Member, messages: ChatMessage[]): Promise<string> =>
      (await call(planner, { system, messages, schema: { name: 'plan', shape: PlanSchema }, signal })).text

    const messages = [...history, fromUser(planPrompt(request))]
    const standIn = rank('reasoning', members, new Map()).find((member) => member.id !== lead.id)
    let problem = ''
    for (const planner of standIn ? [lead, standIn] : [lead]) {
      try {
        const first = await ask(planner, messages)
        // A model that got it wrong usually gets it right once told.
        const planned = parsePlan(first) ?? parsePlan(await ask(planner, first.trim()
          ? [...messages, { role: 'assistant', content: first }, { role: 'user', content: REPLAN_PROMPT }]
          : messages))
        if (planned) {
          if (planner !== lead) emit({ type: 'note', text: `${planner.name} split this up, because ${lead.name} couldn't. ${problem}`.trim() })
          return planned
        }
      } catch (error) {
        if (signal.aborted) throw error
        problem ||= messageOf(error)
        if (error instanceof ProviderError && !error.canHandOff) break
      }
    }
    emit({ type: 'note', text: `This wasn't split up, so one AI answered it whole. ${problem}`.trim() })
    return [whole]
  }

  /**
   * Has a member do a task and returns what it said. `credit` is who the draft records the edits
   * under. `say` receives the text as it is written.
   */
  async function perform(
    member: Member, id: string, direct: boolean, messages: ChatMessage[], credit: string, say?: (text: string) => void
  ): Promise<{ text: string; notes: string[] }> {
    const onActivity = (text: string): void => emit({ type: 'activity', id, text })
    const result = await call(member, {
      system: (direct ? DIRECT_SYSTEM : TASK_SYSTEM) + aboutFiles,
      ...(draft && { tools: fileTools(draft, credit, onActivity), onActivity }),
      ...(options.checkOut && { checkOut: () => options.checkOut!(credit) }),
      messages,
      ...(say && { onText: say }),
      signal
    })
    let { text } = result
    if (!text.trim()) {
      // Some models stop as soon as the files are done, without saying so.
      const changed = draft?.changedBy(credit) ?? []
      if (changed.length === 0) throw new ProviderError('other', `${member.name} sent back an empty reply.`)
      text = `Changed ${changed.join(', ')}.`
      say?.(text)
    }
    const notes = [
      ...(result.truncated ? [`${member.name} hit its length limit, so this may be cut short.`] : []),
      ...(result.notes ?? []),
      ...(result.servedBy ? [`Answered by ${result.servedBy} after ${member.name} declined.`] : [])
    ]
    return { text, notes }
  }

  const loadNow = (): Map<string, number> => new Map(members.map((m) => [m.id, turn.tasks.filter((t) => t.memberId === m.id).length]))

  /**
   * Runs one task, handing it to the next-best member if the first one fails.
   * `direct` means this task is the whole job, so its text is the final answer.
   */
  async function work(id: string, direct: boolean): Promise<void> {
    const task = getTask(id)
    const assigned = members.find((member) => member.id === task.memberId)!
    const others = rank(task.skill, members, loadNow()).filter((member) => member.id !== assigned.id)
    const inputs = task.dependsOn.map(getTask)
    const messages: ChatMessage[] = [
      ...history, fromUser(direct ? request : taskPrompt(request, task, inputs, turn.tasks))
    ]
    const say = (text: string): void => emit(direct ? { type: 'answer-text', text } : { type: 'task-text', id, text })

    for (const member of [assigned, ...others].slice(0, MAX_ATTEMPTS)) {
      emit({
        type: 'task', id,
        patch: { status: 'working', memberId: member.id, memberName: member.name, color: member.color, output: '', activity: [] }
      })
      if (direct) emit({ type: 'answer-reset' })
      let result
      try {
        result = await perform(member, id, direct, messages, id, say)
      } catch (error) {
        draft?.rollback(id)
        if (signal.aborted) throw error
        const message = messageOf(error)
        const handoffs = [...getTask(id).handoffs, { memberName: member.name, error: message }]
        emit({ type: 'task', id, patch: { status: 'failed', error: message, handoffs } })
        if (error instanceof ProviderError && !error.canHandOff) return
        continue
      }
      emit({ type: 'task', id, patch: { notes: result.notes } })
      try {
        if (options.checkWork && draft && draft.changesBy(id).length > 0) {
          await check(draft, id, direct, member, [...messages, { role: 'assistant', content: result.text }], result.text)
        }
      } finally {
        // Its work is finished, even if the user stops the check.
        emit({ type: 'task', id, patch: { status: 'done' } })
      }
      return
    }
  }

  /**
   * Has another member check a finished task's file changes, and sends them back to `author`
   * once if there's a problem. Only throws if the user stops the turn.
   */
  async function check(draft: Draft, id: string, direct: boolean, author: Member, messages: ChatMessage[], reply: string): Promise<void> {
    const task = getTask(id)
    // Corrections are credited separately, so a failed one can be taken back without losing the original work.
    const correction = crypto.randomUUID()
    const set = (next: Partial<Check>): void =>
      emit({ type: 'task', id, patch: { check: { status: 'checking', memberName: '', problem: '', note: '', ...getTask(id).check, ...next } } })

    /** Returns the problem found, or '' if there is none. Throws if nobody could say. */
    const ask = async (checkers: Member[], text: string, earlier: string): Promise<{ checker: Member; problem: string }> => {
      const prompt = checkPrompt(request, task, turn.tasks, text, draft.changesBy(id, correction), (path) => draft.unsaved(path), earlier)
      let failure: unknown
      for (const checker of checkers.slice(0, MAX_CHECKERS)) {
        set({ status: 'checking', memberName: checker.name })
        try {
          const result = await call(checker, {
            system: CHECK_SYSTEM, messages: [...history, fromUser(prompt.text)],
            schema: { name: 'verdict', shape: VerdictSchema }, careful: true, signal
          })
          const problem = parseVerdict(result.text)
          if (problem !== null) {
            set({ note: prompt.complete ? '' : 'These changes were too long to check in full.' })
            return { checker, problem }
          }
          failure = new Error(`${checker.name} didn't give a clear verdict.`)
        } catch (error) {
          if (signal.aborted) throw error
          failure = error
          if (error instanceof ProviderError && !error.canHandOff) break
        }
      }
      throw failure
    }

    try {
      const checkers = checkersFor(task.skill, author, members, loadNow())
      if (checkers.length === 0) return set({ status: 'skipped', note: noCheckerNote(task.skill, members) })
      let first
      try {
        first = await ask(checkers, reply, '')
      } catch (error) {
        if (signal.aborted) throw error
        return set({ status: 'skipped', memberName: '', note: messageOf(error) })
      }
      const { checker, problem } = first
      if (!problem) return set({ status: 'passed' })

      set({ status: 'fixing', problem })
      let fixed
      try {
        fixed = await perform(author, id, direct, [...messages, { role: 'user', content: fixPrompt(problem) }], correction)
      } catch (error) {
        draft.rollback(correction)
        if (signal.aborted) throw error
        return set({ status: 'concern', note: `${author.name} couldn't work on this. ${messageOf(error)}` })
      }
      if (draft.changesBy(correction).length === 0) {
        return set({ status: 'concern', note: `${author.name} looked again and disagreed, so nothing was changed.` })
      }
      emit({ type: 'task', id, patch: { notes: [...new Set([...getTask(id).notes, ...fixed.notes])], ...(!direct && { output: fixed.text }) } })
      if (direct) {
        emit({ type: 'answer-reset' })
        emit({ type: 'answer-text', text: fixed.text })
      }
      try {
        const second = await ask([checker], fixed.text, problem)
        if (second.problem) set({ status: 'concern', problem: second.problem, note: `${author.name} tried to fix this once.` })
        else set({ status: 'fixed' })
      } catch (error) {
        if (signal.aborted) throw error
        set({ status: 'concern', note: `${author.name} worked on this, but it couldn't be checked again. ${messageOf(error)}` })
      }
    } catch (error) {
      const problem = getTask(id).check?.problem
      set(problem ? { status: 'concern', note: 'You stopped before this was settled.' } : { status: 'skipped', memberName: '', note: 'You stopped before it was checked.' })
      throw error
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
        messages: [...history, fromUser(mergePrompt(request, turn.tasks, draft?.changes() ?? []))],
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
    emit({ type: 'planned', tasks: assign(planned, members, options.among) })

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

/** Puts attached files into the messages they came with. Text joins the message; images travel beside it. */
function toMessages(
  earlier: Turn[], turn: Turn, files: Map<string, AttachedFile>
): { history: ChatMessage[]; request: string; images: ImageFile[] } {
  let left = MAX_IMAGES
  const read = ({ prompt, attachments }: Turn): { content: string; images: ImageFile[] } => {
    const images: ImageFile[] = []
    const texts = attachments.map(({ id, name }) => {
      const file = files.get(id)
      if (file && 'text' in file) return `<attached_file name=${JSON.stringify(name)}>\n${file.text}\n</attached_file>`
      if (!file || file.image.data.length > left) return `[The user attached "${name}", but it's no longer available.]`
      left -= file.image.data.length
      images.push(file.image)
      return ''
    })
    return { content: [prompt, ...texts.filter(Boolean)].join('\n\n'), images }
  }
  // Newest first, so it's the oldest images that are left out.
  const { content: request, images } = read(turn)
  const history = earlier
    .filter(({ status, answer }) => status === 'done' && answer.trim())
    .toReversed()
    .map((past): ChatMessage[] => {
      const { content, images: seen } = read(past)
      return [{ role: 'user', content, ...(seen.length > 0 && { images: seen }) }, { role: 'assistant', content: past.answer }]
    })
  return { history: history.toReversed().flat(), request, images }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
