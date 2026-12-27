import { create } from 'zustand'
import type { Bridge, Requests, Result, Update } from '@shared/ipc'
import { applyEvent } from '@shared/run'
import {
  DEFAULT_SETTINGS, isActive,
  type Conversation, type ConversationSummary, type ModelOption, type Settings, type Strengths
} from '@shared/types'
import { prepareFile, type PendingFile } from './files'

declare global {
  interface Window {
    app: Bridge
  }
}

/** Unwraps a reply from the main process, turning a failure into a normal thrown error. */
export async function unwrap<T>(reply: Promise<Result<T>>): Promise<T> {
  const result = await reply
  if (!result.ok) throw new Error(result.error)
  return result.value
}

export interface Question { title: string; detail: string; action: string }

interface State {
  ready: boolean
  settings: Settings
  /** False if the last key entered couldn't be stored securely. */
  keysAreSaved: boolean
  platform: string
  version: string
  system: string
  update: Update | null
  conversations: ConversationSummary[]
  current: Conversation | null
  /** The folder the next message will use. */
  folder: string | null
  /** The files that will go with it. */
  files: PendingFile[]
  /** Conversations being answered, and ones that finished while you were looking at another. */
  progress: Record<string, 'working' | 'ready'>
  teamOpen: boolean
  sidebarOpen: boolean
  aboutOpen: boolean
  /** The task whose full details are showing. */
  openTask: { turnId: string; taskId: string } | null
  error: string | null
  question: Question | null

  load(): Promise<void>
  attempt(action: () => Promise<void>): Promise<void>
  showTeam(open: boolean): void
  showSidebar(open: boolean): void
  showTask(task: State['openTask']): void
  showAbout(open: boolean): void
  lookForUpdate(): Promise<void>
  dismissError(): void
  /** Shows a question, and resolves to whether the user agreed. */
  ask(question: Question): Promise<boolean>
  answer(agreed: boolean): void
  newConversation(): void
  open(id: string): Promise<void>
  remove(id: string): Promise<void>
  rename(id: string, title: string): Promise<void>
  send(prompt: string): Promise<boolean>
  /** Answers an earlier message again, dropping what came after it. A null prompt keeps its wording. */
  redo(turnId: string, prompt: string | null): Promise<boolean>
  addFiles(files: File[]): Promise<void>
  removeFile(id: string): void
  stop(): Promise<void>
  chooseFolder(): Promise<void>
  removeFolder(): void
  settleChanges(turnId: string, action: 'applyChanges' | 'undoChanges' | 'discardChanges'): Promise<void>
  startDemo(): Promise<void>
  connect(input: Parameters<Requests['connect']>[0]): Promise<string>
  disconnect(id: string): Promise<void>
  setModels(connectionId: string, models: ModelOption[]): Promise<void>
  setStrengths(memberId: string, strengths: Strengths): Promise<void>
  setLead(memberId: string | null): Promise<void>
  setCheckWork(on: boolean): Promise<void>
  setMonthlyLimit(dollars: number | null): Promise<void>
  setCheckForUpdates(on: boolean): Promise<void>
}

let onAnswer: ((agreed: boolean) => void) | undefined

const MAX_FILES = 10

/** Lets go of the pictures, once their closing animation is over. */
function clearFiles(files: PendingFile[]): void {
  setTimeout(() => files.forEach(({ preview }) => preview && URL.revokeObjectURL(preview)), 1000)
}

export const useApp = create<State>((set, get) => ({
  ready: false,
  settings: DEFAULT_SETTINGS,
  keysAreSaved: true,
  platform: '',
  version: '',
  system: '',
  update: null,
  conversations: [],
  current: null,
  folder: null,
  files: [],
  progress: {},
  teamOpen: false,
  sidebarOpen: false,
  aboutOpen: false,
  openTask: null,
  error: null,
  question: null,

  load: () =>
    get().attempt(async () => {
      const [state, conversations] = await Promise.all([unwrap(window.app.getState()), unwrap(window.app.listConversations())])
      set({ ...state, conversations, ready: true })
    }),

  async attempt(action) {
    set({ error: null })
    try {
      await action()
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) })
    }
  },

  showTeam: (teamOpen) => set({ teamOpen, openTask: null, sidebarOpen: false }),
  showSidebar: (sidebarOpen) => set({ sidebarOpen }),
  showTask: (openTask) => set({ openTask }),
  showAbout: (aboutOpen) => set({ aboutOpen, sidebarOpen: false }),
  // Nobody asked for this, so a problem isn't worth a message. A version found earlier stays.
  lookForUpdate: async () => {
    const reply = await window.app.findUpdate()
    if (reply.ok && reply.value) set({ update: reply.value })
  },
  dismissError: () => set({ error: null }),
  ask: (question) => {
    onAnswer?.(false)
    set({ question })
    return new Promise((resolve) => { onAnswer = resolve })
  },
  answer: (agreed) => {
    set({ question: null })
    onAnswer?.(agreed)
    onAnswer = undefined
  },
  newConversation: () => {
    clearFiles(get().files)
    set({ current: null, folder: null, files: [], openTask: null, sidebarOpen: false })
  },

  open: (id) =>
    get().attempt(async () => {
      const current = await unwrap(window.app.getConversation(id))
      const { [id]: status, ...others } = get().progress
      if (get().current?.id !== id) {
        clearFiles(get().files)
        set({ files: [] })
      }
      set({ current, folder: current.folder, openTask: null, sidebarOpen: false, ...(status === 'ready' && { progress: others }) })
    }),

  remove: (id) =>
    get().attempt(async () => {
      const conversations = await unwrap(window.app.deleteConversation(id))
      if (get().current?.id === id) get().newConversation()
      set({ conversations })
    }),
  rename: (id, title) => get().attempt(async () => set({ conversations: await unwrap(window.app.renameConversation(id, title)) })),

  async send(prompt) {
    let sent = false
    const { files } = get()
    await get().attempt(async () => {
      const current = await unwrap(window.app.send(get().current?.id ?? null, prompt, get().folder, files.map((file) => file.id)))
      clearFiles(files)
      set({ current, folder: current.folder, files: get().files.filter((file) => !files.includes(file)), openTask: null })
      sent = true
      set({ conversations: await unwrap(window.app.listConversations()) })
    })
    return sent
  },

  async redo(turnId, prompt) {
    const { current, ask, attempt } = get()
    const at = current?.turns.findIndex((turn) => turn.id === turnId) ?? -1
    if (!current || at === -1) return false
    const dropped = current.turns.slice(at)
    const saved = dropped.some((turn) => turn.changesStatus === 'applied' && turn.changes.length > 0)
    if (dropped.length > 1 || saved) {
      const agreed = await ask({
        title: prompt === null ? 'Try this answer again?' : 'Send the edited message?',
        detail: [
          dropped.length > 1 ? 'Everything after this message will be removed.' : 'This answer will be replaced.',
          ...(saved ? ['Changes already saved to your folder will stay, but you won’t be able to undo them here.'] : [])
        ].join(' '),
        action: prompt === null ? 'Try Again' : 'Send'
      })
      if (!agreed) return false
    }
    let sent = false
    await attempt(async () => {
      const updated = await unwrap(window.app.redo(current.id, turnId, prompt))
      sent = true
      if (get().current?.id === updated.id) set({ current: updated, folder: updated.folder, openTask: null })
      set({ conversations: await unwrap(window.app.listConversations()) })
    })
    return sent
  },

  addFiles: (added) =>
    get().attempt(async () => {
      if (get().files.length + added.length > MAX_FILES) throw new Error(`You can attach up to ${MAX_FILES} files to a message.`)
      const results = await Promise.allSettled(added.map(prepareFile))
      set({ files: [...get().files, ...results.filter((r) => r.status === 'fulfilled').map((r) => r.value)] })
      const failed = results.find((r) => r.status === 'rejected')
      if (failed) throw failed.reason
    }),
  removeFile: (id) => {
    clearFiles(get().files.filter((file) => file.id === id))
    set({ files: get().files.filter((file) => file.id !== id) })
  },

  stop: () =>
    get().attempt(async () => {
      const { current } = get()
      if (current) await unwrap(window.app.stop(current.id))
    }),

  chooseFolder: () =>
    get().attempt(async () => {
      const folder = await unwrap(window.app.chooseFolder())
      if (folder) set({ folder })
    }),
  removeFolder: () => set({ folder: null }),
  settleChanges: (turnId, action) =>
    get().attempt(async () => {
      const { current } = get()
      if (!current) return
      const updated = await unwrap(window.app[action](current.id, turnId))
      if (get().current?.id === updated.id) set({ current: updated })
    }),

  startDemo: () =>
    get().attempt(async () => {
      await get().connect({ kind: 'demo', label: '', baseURL: '', apiKey: '' })
    }),

  // These throw, so the form that called them can show the message next to the field.
  async connect(input) {
    const { settings, connectionId, keyIsSaved } = await unwrap(window.app.connect(input))
    set({ settings, keysAreSaved: keyIsSaved })
    return connectionId
  },
  disconnect: (id) => get().attempt(async () => set({ settings: await unwrap(window.app.disconnect(id)) })),
  setModels: (id, models) => get().attempt(async () => set({ settings: await unwrap(window.app.setModels(id, models)) })),
  setStrengths: (id, strengths) =>
    get().attempt(async () => set({ settings: await unwrap(window.app.setStrengths(id, strengths)) })),
  setLead: (id) => get().attempt(async () => set({ settings: await unwrap(window.app.setLead(id)) })),
  setCheckWork: (on) => get().attempt(async () => set({ settings: await unwrap(window.app.setCheckWork(on)) })),
  setMonthlyLimit: (dollars) => get().attempt(async () => set({ settings: await unwrap(window.app.setMonthlyLimit(dollars)) })),
  setCheckForUpdates: (on) =>
    get().attempt(async () => {
      const settings = await unwrap(window.app.setCheckForUpdates(on))
      set({ settings, ...(!on && { update: null }) })
    })
}))

export function listenForProgress(): () => void {
  const stopShowing = window.app.onShow((id) => void useApp.getState().open(id))
  const stopRunning = window.app.onRun(({ conversationId, turnId, events }) => {
    const { current, progress, attempt } = useApp.getState()
    const finished = events.some((event) => event.type === 'finished')
    const isShown = current?.id === conversationId
    if (finished || progress[conversationId] !== 'working') {
      const { [conversationId]: _, ...others } = progress
      const status = finished ? (isShown ? null : 'ready' as const) : ('working' as const)
      useApp.setState({ progress: status ? { ...others, [conversationId]: status } : others })
    }
    if (!isShown) return
    useApp.setState({
      current: {
        ...current,
        turns: current.turns.map((turn) => (turn.id === turnId ? events.reduce(applyEvent, turn) : turn))
      }
    })
    // Swap in the saved copy at the end, in case any update was missed along the way.
    if (finished) {
      void attempt(async () => {
        const saved = await unwrap(window.app.getConversation(conversationId))
        if (useApp.getState().current?.turns.at(-1)?.id === turnId) useApp.setState({ current: saved })
      })
    }
  })
  return () => {
    stopShowing()
    stopRunning()
  }
}

export const useBusy = (): boolean => useApp((s) => s.current?.turns.some(isActive) ?? false)
