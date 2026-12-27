import { applyEvent, newTurn, type RunEvent } from '@shared/run'
import type { RunMessage } from '@shared/ipc'
import type { ChangesStatus, Conversation, Member, Settings, Turn } from '@shared/types'
import { Draft } from './files/draft'
import { Folder } from './files/folder'
import { Workspace } from './files/workspace'
import { chooseLead } from './orchestrator/route'
import { runTurn, type Generate } from './orchestrator/run'
import type { Store } from './store'

const FLUSH_MS = 40

const ALLOWED_FROM: Record<'applied' | 'undone' | 'discarded', ChangesStatus[]> = {
  applied: ['proposed', 'undone'],
  undone: ['applied'],
  discarded: ['proposed']
}

/** Starts and stops turns, saves them, and streams their progress to the window. */
export class Runs {
  private readonly active = new Map<string, { conversation: Conversation; abort: AbortController; finished: Promise<void> }>()

  private settling: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly store: Store,
    private readonly generate: Generate,
    private readonly publish: (message: RunMessage) => void,
    /** Where agents' private copies of folders go. */
    private readonly workspaces: string
  ) {}

  async getConversation(id: string): Promise<Conversation> {
    return this.active.get(id)?.conversation ?? this.store.getConversation(id)
  }

  /** `folder` must already have passed checkFolder. */
  async start(conversationId: string | null, prompt: string, settings: Settings, folder: string | null = null): Promise<Conversation> {
    if (conversationId && this.active.has(conversationId)) throw new Error('Wait for the current answer, or stop it first.')
    const lead = chooseLead(settings.members, settings.leadId)
    if (!lead) throw new Error('Connect an AI first.')

    const now = Date.now()
    const existing: Conversation = conversationId
      ? await this.store.getConversation(conversationId)
      : { id: crypto.randomUUID(), title: titleFrom(prompt), createdAt: now, updatedAt: now, folder, turns: [] }

    // A follow-up keeps working on changes that haven't been saved yet, rather than starting over.
    const last = existing.turns.at(-1)
    const unsaved = last && folder && last.folder === folder && last.changesStatus === 'proposed' ? last.changes : []
    const earlier = unsaved.length > 0 ? existing.turns.with(-1, { ...last!, changesStatus: 'carried' }) : existing.turns
    // The new turn holds them from the start, so they aren't lost if the app closes partway.
    const turn = { ...newTurn(crypto.randomUUID(), prompt, lead.name, now, folder), changes: unsaved }
    const draft = folder ? new Draft(new Folder(folder), unsaved) : undefined

    const conversation = { ...existing, folder, updatedAt: now, turns: [...earlier, turn] }
    await this.store.saveConversation(conversation)

    const abort = new AbortController()
    const finished = this.run(conversation, turn.id, settings, lead, draft, abort.signal)
    this.active.set(conversation.id, { conversation, abort, finished })
    return conversation
  }

  /** Resolves once the turn has fully stopped and been saved. */
  async stop(conversationId: string): Promise<void> {
    const run = this.active.get(conversationId)
    run?.abort.abort()
    await run?.finished
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.active.keys()].map((id) => this.stop(id)))
  }

  /** Saves a turn's file changes to disk, or puts the files back. Refuses if they've been edited since. */
  async settleChanges(conversationId: string, turnId: string, status: 'applied' | 'undone' | 'discarded'): Promise<Conversation> {
    // One at a time, so a double click can't do it twice.
    const result = this.settling.then(() => this.settle(conversationId, turnId, status))
    this.settling = result.catch(() => {})
    return result
  }

  private async settle(conversationId: string, turnId: string, status: 'applied' | 'undone' | 'discarded'): Promise<Conversation> {
    if (this.active.has(conversationId)) throw new Error('Wait for the current answer, or stop it first.')
    const conversation = await this.store.getConversation(conversationId)
    const turn = conversation.turns.find((t) => t.id === turnId)
    if (!turn?.folder || turn.changes.length === 0) throw new Error('There are no file changes here.')
    if (turn.changesStatus === status) return conversation
    if (!ALLOWED_FROM[status].includes(turn.changesStatus)) throw new Error('These changes have already been dealt with.')

    if (status !== 'discarded') {
      const forward = status === 'applied'
      await new Folder(turn.folder).replace(
        turn.changes.map(({ path, before, after }) => ({ path, from: forward ? before : after, to: forward ? after : before }))
      )
    }
    const turns: Turn[] = conversation.turns.map((t) => (t.id === turnId ? { ...t, changesStatus: status } : t))
    const updated = { ...conversation, turns }
    await this.store.saveConversation(updated)
    return updated
  }

  private async run(
    initial: Conversation, turnId: string, settings: Settings, lead: Member, draft: Draft | undefined, signal: AbortSignal
  ): Promise<void> {
    // Let start() register this run and return the conversation before any progress is sent.
    await new Promise((resolve) => setImmediate(resolve))

    let conversation = initial
    let pending: RunEvent[] = []
    let timer: NodeJS.Timeout | undefined

    // The snapshot in `active` changes only here, so it always matches what the window has been sent.
    const flush = (): void => {
      clearTimeout(timer)
      timer = undefined
      if (pending.length === 0) return
      const events = pending
      pending = []
      conversation = {
        ...conversation,
        turns: conversation.turns.map((turn) => (turn.id === turnId ? events.reduce(applyEvent, turn) : turn))
      }
      const run = this.active.get(conversation.id)
      if (run) run.conversation = conversation
      this.publish({ conversationId: conversation.id, turnId, events })
    }
    const emit = (event: RunEvent): void => {
      const last = pending.at(-1)
      if (event.type === 'answer-text' && last?.type === 'answer-text') {
        pending[pending.length - 1] = { ...last, text: last.text + event.text }
      } else if (event.type === 'task-text' && last?.type === 'task-text' && last.id === event.id) {
        pending[pending.length - 1] = { ...last, text: last.text + event.text }
      } else {
        pending.push(event)
      }
      timer ??= setTimeout(flush, FLUSH_MS)
    }

    const turn = initial.turns.at(-1)!
    await runTurn({
      turn, lead, signal, emit, draft,
      checkOut: draft && ((task) => Workspace.open(draft, task, this.workspaces)),
      history: initial.turns.slice(0, -1),
      members: settings.members,
      maxParallel: settings.maxParallel,
      checkWork: settings.checkWork,
      generate: this.generate
    })
    // Save before announcing the end, so the window can reload the finished conversation.
    const finalEvents = pending.splice(0)
    flush()
    pending = finalEvents
    const finalTurns = conversation.turns.map((t) => (t.id === turnId ? finalEvents.reduce(applyEvent, t) : t))
    try {
      await this.store.saveConversation({ ...conversation, updatedAt: Date.now(), turns: finalTurns })
    } catch (error) {
      pending.push({ type: 'note', text: `This conversation couldn't be saved. ${String(error)}` })
    }
    flush()
    this.active.delete(conversation.id)
  }
}

function titleFrom(prompt: string): string {
  const line = prompt.trim().split('\n')[0]!.trim()
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line
}
