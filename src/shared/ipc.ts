import type { RunEvent } from './run'
import type { Attachment, Conversation, ConversationSummary, ModelOption, ProviderKind, SearchResult, Settings, SpendingSummary, Strengths } from './types'

export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

export interface ConnectInput {
  kind: ProviderKind
  label: string
  baseURL: string
  apiKey: string
  /** For agents the user adds themselves. */
  command?: string | undefined
}

export interface AppState {
  settings: Settings
  platform: string
  version: string
  /** The system's name, version and processor, for problem reports. */
  system: string
}

export interface Update { version: string; url: string }

/** Every request the window can make. Channel names are the keys of this interface. */
export interface Requests {
  getState(): AppState
  /** `keyIsSaved` is false when the system has no secure key storage. The key then lasts only until the app closes. */
  connect(input: ConnectInput): { settings: Settings; connectionId: string; keyIsSaved: boolean }
  disconnect(connectionId: string): Settings
  listModels(connectionId: string): ModelOption[]
  setModels(connectionId: string, models: ModelOption[]): Settings
  setStrengths(memberId: string, strengths: Strengths): Settings
  setLead(memberId: string | null): Settings
  setCheckWork(on: boolean): Settings
  /** What this month has cost so far. */
  getSpending(): SpendingSummary
  setMonthlyLimit(dollars: number | null): Settings
  /** A newer version, if there is one and the user wants to hear about it. */
  findUpdate(): Update | null
  setCheckForUpdates(on: boolean): Settings
  findOllama(): { running: boolean; models: number }
  /** Which of the coding agents this app knows are installed. */
  findAgents(): ProviderKind[]
  listConversations(): ConversationSummary[]
  getConversation(id: string): Conversation
  deleteConversation(id: string): ConversationSummary[]
  renameConversation(id: string, title: string): ConversationSummary[]
  searchConversations(query: string): SearchResult[]
  /** Asks the user to pick a folder. Null if they cancel. */
  chooseFolder(): string | null
  /** Checks a file and holds it until it's sent. Images must already be PNG or JPEG. */
  addFile(name: string, data: Uint8Array): Attachment
  /** An image from a message that was sent. */
  getImage(conversationId: string, attachmentId: string): Uint8Array
  send(conversationId: string | null, prompt: string, folder: string | null, attachmentIds: string[]): Conversation
  /** Goes back to an earlier message and answers it again, dropping what came after. A null prompt keeps its wording. */
  redo(conversationId: string, turnId: string, prompt: string | null): Conversation
  stop(conversationId: string): void
  /** Saves, takes back or drops the file changes from one turn. */
  applyChanges(conversationId: string, turnId: string): Conversation
  undoChanges(conversationId: string, turnId: string): Conversation
  discardChanges(conversationId: string, turnId: string): Conversation
}
export type RequestName = keyof Requests

export const REQUEST_NAMES: RequestName[] = [
  'getState', 'connect', 'disconnect', 'listModels', 'setModels', 'setStrengths', 'setLead', 'setCheckWork',
  'getSpending', 'setMonthlyLimit', 'findUpdate', 'setCheckForUpdates',
  'findOllama', 'findAgents', 'listConversations', 'getConversation', 'deleteConversation',
  'renameConversation', 'searchConversations', 'chooseFolder', 'addFile', 'getImage', 'send', 'redo', 'stop',
  'applyChanges', 'undoChanges', 'discardChanges'
]

export interface RunMessage {
  conversationId: string
  turnId: string
  events: RunEvent[]
}
export const RUN_CHANNEL = 'run-events'
/** Asks the window to show a conversation, after its notification is clicked. */
export const SHOW_CHANNEL = 'show-conversation'

export type Bridge = {
  [K in RequestName]: (...args: Parameters<Requests[K]>) => Promise<Result<ReturnType<Requests[K]>>>
} & {
  onRun(listener: (message: RunMessage) => void): () => void
  onShow(listener: (conversationId: string) => void): () => void
}
