import { create } from 'zustand'
import type { Bridge, Requests, Result } from '@shared/ipc'
import { applyEvent } from '@shared/run'
import {
  DEFAULT_SETTINGS, isActive,
  type Conversation, type ConversationSummary, type ModelOption, type Settings, type Strengths
} from '@shared/types'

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
  keysAreSaved: boolean
  platform: string
  conversations: ConversationSummary[]
  current: Conversation | null
  /** The folder the next message will use. */
  folder: string | null
  teamOpen: boolean
  sidebarOpen: boolean
  /** The task whose full details are showing. */
  openTask: { turnId: string; taskId: string } | null
  error: string | null
  question: Question | null

  load(): Promise<void>
  attempt(action: () => Promise<void>): Promise<void>
  showTeam(open: boolean): void
  showSidebar(open: boolean): void
  showTask(task: State['openTask']): void
  dismissError(): void
  /** Shows a question, and resolves to whether the user agreed. */
  ask(question: Question): Promise<boolean>
  answer(agreed: boolean): void
  newConversation(): void
  open(id: string): Promise<void>
  remove(id: string): Promise<void>
  send(prompt: string): Promise<boolean>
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
}

let onAnswer: ((agreed: boolean) => void) | undefined

export const useApp = create<State>((set, get) => ({
  ready: false,
  settings: DEFAULT_SETTINGS,
  keysAreSaved: true,
  platform: '',
  conversations: [],
  current: null,
  folder: null,
  teamOpen: false,
  sidebarOpen: false,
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
  newConversation: () => set({ current: null, folder: null, openTask: null, sidebarOpen: false }),

  open: (id) =>
    get().attempt(async () => {
      const current = await unwrap(window.app.getConversation(id))
      set({ current, folder: current.folder, openTask: null, sidebarOpen: false })
    }),

  remove: (id) =>
    get().attempt(async () => {
      const conversations = await unwrap(window.app.deleteConversation(id))
      set({ conversations, ...(get().current?.id === id && { current: null, folder: null, openTask: null }) })
    }),

  async send(prompt) {
    let sent = false
    await get().attempt(async () => {
      const current = await unwrap(window.app.send(get().current?.id ?? null, prompt, get().folder))
      set({ current, folder: current.folder, openTask: null })
      sent = true
      set({ conversations: await unwrap(window.app.listConversations()) })
    })
    return sent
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
    const { settings, connectionId } = await unwrap(window.app.connect(input))
    set({ settings })
    return connectionId
  },
  disconnect: (id) => get().attempt(async () => set({ settings: await unwrap(window.app.disconnect(id)) })),
  setModels: (id, models) => get().attempt(async () => set({ settings: await unwrap(window.app.setModels(id, models)) })),
  setStrengths: (id, strengths) =>
    get().attempt(async () => set({ settings: await unwrap(window.app.setStrengths(id, strengths)) })),
  setLead: (id) => get().attempt(async () => set({ settings: await unwrap(window.app.setLead(id)) })),
  setCheckWork: (on) => get().attempt(async () => set({ settings: await unwrap(window.app.setCheckWork(on)) }))
}))

export function listenForProgress(): () => void {
  return window.app.onRun(({ conversationId, turnId, events }) => {
    const { current, open } = useApp.getState()
    if (current?.id !== conversationId) return
    useApp.setState({
      current: {
        ...current,
        turns: current.turns.map((turn) => (turn.id === turnId ? events.reduce(applyEvent, turn) : turn))
      }
    })
    // Swap in the saved copy at the end, in case any update was missed along the way.
    if (events.some((event) => event.type === 'finished')) {
      // Keep whatever the user has open or picked in the meantime.
      const { openTask, folder } = useApp.getState()
      void open(conversationId).then(() => useApp.setState({ openTask, folder }))
    }
  })
}

export const useBusy = (): boolean => useApp((s) => s.current?.turns.some(isActive) ?? false)
