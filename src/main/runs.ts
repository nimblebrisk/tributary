import { applyEvent, newTurn, type RunEvent } from '@shared/run'
import type { RunMessage } from '@shared/ipc'
import type { ChangesStatus, Conversation, ConversationSummary, Member, SearchResult, Settings, Turn } from '@shared/types'
import { MAX_ATTACHMENTS, openAttachment, type AttachedFile, type NewFile } from './files/attachments'
import { Draft } from './files/draft'
import { Folder } from './files/folder'
import { Workspace } from './files/workspace'
import { Resting } from './orchestrator/rest'
import { chooseLead } from './orchestrator/route'
import { runTurn, type Generate } from './orchestrator/run'
import type { Store } from './store'

const FLUSH_MS = 40

const ALLOWED_FROM: Record<'applied' | 'undone' | 'discarded', ChangesStatus[]> = {
  applied: ['proposed', 'undone'],
  undone: ['applied'],
  discarded: ['proposed']
}

export interface NewMessage {
  prompt: string
  /** Must already have passed checkFolder. */
  folder?: string | null
  files?: NewFile[]
}

/** Starts and stops turns, saves them, and streams their progress to the window. */
export class Runs {
  private readonly active = new Map<string, { conversation: Conversation; abort: AbortController; finished: Promise<void> }>()

  private readonly resting = new Resting()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly store: Store,
    private readonly generate: Generate,
    private readonly publish: (message: RunMessage) => void,
    /** Where agents' private copies of folders go. */
    private readonly workspaces: string,
    /** Called when an answer is finished and saved. */
    private readonly onFinished: (conversation: Conversation) => void = () => {},
    /** Says who can still be used, once the spending limit is reached. Null while it isn't. */
    private readonly checkLimit: () => { isFree: (member: Member) => boolean; message: string } | null = () => null
  ) {}

  async getConversation(id: string): Promise<Conversation> {
    return this.active.get(id)?.conversation ?? this.store.getConversation(id)
  }

  async listConversations(): Promise<ConversationSummary[]> {
    return this.withLatestTitles(await this.store.listConversations())
  }

  async searchConversations(query: string): Promise<SearchResult[]> {
    return this.withLatestTitles(await this.store.searchConversations(query))
  }

  /** A conversation renamed while it's being answered isn't saved until that's done. */
  private withLatestTitles<T extends ConversationSummary>(list: T[]): T[] {
    return list.map((entry) => ({ ...entry, title: this.active.get(entry.id)?.conversation.title ?? entry.title }))
  }

  rename(id: string, title: string): Promise<void> {
    return this.oneAtATime(async () => {
      const run = this.active.get(id)
      if (run) run.conversation = { ...run.conversation, title }
      else await this.store.saveConversation({ ...(await this.store.getConversation(id)), title })
    })
  }

  delete(id: string): Promise<void> {
    return this.oneAtATime(async () => {
      await this.stop(id)
      await this.store.deleteConversation(id)
    })
  }

  /** Answers a new message, in a new conversation if `conversationId` is null. */
  start(conversationId: string | null, message: NewMessage, settings: Settings): Promise<Conversation> {
    return this.oneAtATime(async () => {
      this.checkIdle(conversationId)
      const now = Date.now()
      const { prompt, folder = null, files = [] } = message
      if (files.length > MAX_ATTACHMENTS) throw new Error(`You can attach up to ${MAX_ATTACHMENTS} files to a message.`)
      const existing: Conversation = conversationId
        ? await this.store.getConversation(conversationId)
        : { id: crypto.randomUUID(), title: titleFrom(prompt), createdAt: now, updatedAt: now, folder, turns: [] }
      const turn = newTurn(crypto.randomUUID(), prompt, '', now, folder, files.map((file) => file.attachment))
      return this.begin(existing, turn, settings, files)
    })
  }

  /** Answers an earlier message again, with new wording if there's a `prompt`. Everything after it is dropped. */
  redo(conversationId: string, turnId: string, prompt: string | null, settings: Settings, checkFolder: (folder: string) => Promise<string>): Promise<Conversation> {
    return this.oneAtATime(async () => {
      this.checkIdle(conversationId)
      const conversation = await this.store.getConversation(conversationId)
      const at = conversation.turns.findIndex((turn) => turn.id === turnId)
      const old = conversation.turns[at]
      if (!old) throw new Error('That message is no longer there.')

      const turns = conversation.turns.slice(0, at)
      const previous = turns.at(-1)
      // Its unsaved changes had moved into the turns being dropped, so take back whatever became of them.
      if (previous?.changesStatus === 'carried') {
        const holder = conversation.turns.slice(at).find((turn) => turn.changesStatus !== 'carried')
        turns[at - 1] = { ...previous, changesStatus: holder?.changesStatus ?? 'proposed' }
      }
      const wording = prompt ?? old.prompt
      const wasAutomatic = at === 0 && conversation.title === titleFrom(old.prompt)
      const folder = old.folder && (await checkFolder(old.folder))
      const turn = newTurn(crypto.randomUUID(), wording, '', Date.now(), folder, old.attachments)
      const started = await this.begin({ ...conversation, turns, ...(wasAutomatic && { title: titleFrom(wording) }) }, turn, settings, [])
      await this.store.tidyAttachments(started)
      return started
    })
  }

  private checkIdle(conversationId: string | null): void {
    if (conversationId && this.active.has(conversationId)) throw new Error('Wait for the current answer, or stop it first.')
  }

  /** Adds `added` to a conversation, saves it, and starts answering. Changes nothing if it can't. */
  private async begin(existing: Conversation, added: Turn, settings: Settings, newFiles: NewFile[]): Promise<Conversation> {
    const { folder } = added
    const limit = this.checkLimit()
    const affordable = limit ? settings.members.filter(limit.isFree) : settings.members
    if (limit && settings.members.length > 0 && affordable.length === 0) throw new Error(limit.message)
    const { members, among } = whoCanHelp(affordable, existing.turns, added, limit !== null)
    const lead = chooseLead(members, settings.leadId)!

    // A follow-up keeps working on changes that haven't been saved yet, rather than starting over.
    const last = existing.turns.at(-1)
    const unsaved = last && folder && last.folder === folder && last.changesStatus === 'proposed' ? last.changes : []
    const earlier = unsaved.length > 0 ? existing.turns.with(-1, { ...last!, changesStatus: 'carried' }) : existing.turns
    // The new turn holds them from the start, so they aren't lost if the app closes partway.
    const notes = affordable.length < settings.members.length ? ['Only your free AIs worked on this, because you’ve reached your spending limit.'] : []
    const turn = { ...added, leadName: lead.name, changes: unsaved, notes }
    const draft = folder ? new Draft(new Folder(folder), unsaved) : undefined

    const conversation = { ...existing, folder, updatedAt: added.createdAt, turns: [...earlier, turn] }
    await this.store.saveAttachments(conversation.id, newFiles)
    await this.store.saveConversation(conversation)

    const abort = new AbortController()
    const finished = this.run(conversation, turn.id, { ...settings, members }, lead, among, draft, abort.signal)
    this.active.set(conversation.id, { conversation, abort, finished })
    return conversation
  }

  private async openFiles({ id, turns }: Conversation): Promise<Map<string, AttachedFile>> {
    const opened = await Promise.all(turns.flatMap((turn) => turn.attachments).map(async (file) => {
      const data = await this.store.readAttachment(id, file.id)
      return data ? [[file.id, openAttachment(file, data)] as const] : []
    }))
    return new Map(opened.flat())
  }

  /** Runs jobs that change saved conversations in turn, so they can't overwrite each other or happen twice. */
  private oneAtATime<T>(job: () => Promise<T>): Promise<T> {
    const result = this.queue.then(job)
    this.queue = result.catch(() => {})
    return result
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
  settleChanges(conversationId: string, turnId: string, status: 'applied' | 'undone' | 'discarded'): Promise<Conversation> {
    return this.oneAtATime(() => this.settle(conversationId, turnId, status))
  }

  private async settle(conversationId: string, turnId: string, status: 'applied' | 'undone' | 'discarded'): Promise<Conversation> {
    this.checkIdle(conversationId)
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
    initial: Conversation, turnId: string, settings: Settings, lead: Member, among: string, draft: Draft | undefined, signal: AbortSignal
  ): Promise<void> {
    // Let start() register this run and return the conversation before any progress is sent.
    await new Promise((resolve) => setImmediate(resolve))

    // The copy in `active` changes only here and when it's renamed, so it matches what the window has been sent.
    const current = this.active.get(initial.id)!
    const withEvents = (events: RunEvent[]): Turn[] =>
      current.conversation.turns.map((turn) => (turn.id === turnId ? events.reduce(applyEvent, turn) : turn))
    let pending: RunEvent[] = []
    let timer: NodeJS.Timeout | undefined

    const flush = (): void => {
      clearTimeout(timer)
      timer = undefined
      if (pending.length === 0) return
      const events = pending
      pending = []
      current.conversation = { ...current.conversation, turns: withEvents(events) }
      this.publish({ conversationId: initial.id, turnId, events })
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
      turn, lead, among, signal, emit, draft, resting: this.resting,
      files: await this.openFiles(initial),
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
    try {
      const finished = { ...current.conversation, updatedAt: Date.now(), turns: withEvents(finalEvents) }
      let title
      do {
        title = current.conversation.title
        await this.store.saveConversation({ ...finished, title })
      } while (title !== current.conversation.title) // It was renamed while that was being written.
    } catch (error) {
      pending.push({ type: 'note', text: `This conversation couldn't be saved. ${String(error)}` })
    }
    flush()
    this.active.delete(initial.id)
    this.onFinished(current.conversation)
  }
}

/** When there are images to look at, leaves out anyone known not to be able to. */
function whoCanHelp(members: Member[], earlier: Turn[], added: Turn, onlyFree: boolean): { members: Member[]; among: string } {
  if (members.length === 0) throw new Error('Connect an AI first.')
  const hasImage = (turn: Turn): boolean => turn.attachments.some((file) => file.kind === 'image')
  const among = onlyFree ? ' within your spending limit' : ''
  if (![...earlier, added].some(hasImage)) return { members, among }
  const maybe = members.filter((member) => canSee(member) !== false)
  // Someone who might be able to is only worth asking when nobody is known to be.
  const sure = hasImage(added) ? maybe.filter((member) => canSee(member)) : []
  const able = sure.length > 0 ? sure : maybe
  if (able.length === 0) {
    if (hasImage(added)) throw new Error(`Nobody on your team${among} can look at images. Add a model that can, or remove the image.`)
    return { members, among }
  }
  return { members: able, among: able.length < members.length ? `${among} who can look at images` : among }
}

/** Undefined if there's no telling. Google and coding agents don't say, but every model in these families can. */
const canSee = ({ images, model }: Member): boolean | undefined => images ?? (/\b(gemini-[2-9]|claude-|gpt-[5-9])/i.test(model) || undefined)

function titleFrom(prompt: string): string {
  const line = prompt.trim().split('\n')[0]!.trim()
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line
}
