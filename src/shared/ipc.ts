import type { RunEvent } from './run'
import type { Conversation, ConversationSummary, ModelOption, ProviderKind, Settings, Strengths } from './types'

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
  /** False when the system has no secure key storage; keys then last only until the app closes. */
  keysAreSaved: boolean
  platform: string
}

/** Every request the window can make. Channel names are the keys of this interface. */
export interface Requests {
  getState(): AppState
  connect(input: ConnectInput): { settings: Settings; connectionId: string }
  disconnect(connectionId: string): Settings
  listModels(connectionId: string): ModelOption[]
  setModels(connectionId: string, models: ModelOption[]): Settings
  setStrengths(memberId: string, strengths: Strengths): Settings
  setLead(memberId: string | null): Settings
  setCheckWork(on: boolean): Settings
  findOllama(): { running: boolean; models: number }
  /** Which of the coding agents this app knows are installed. */
  findAgents(): ProviderKind[]
  listConversations(): ConversationSummary[]
  getConversation(id: string): Conversation
  deleteConversation(id: string): ConversationSummary[]
  /** Asks the user to pick a folder. Null if they cancel. */
  chooseFolder(): string | null
  send(conversationId: string | null, prompt: string, folder: string | null): Conversation
  stop(conversationId: string): void
  /** Saves, takes back or drops the file changes from one turn. */
  applyChanges(conversationId: string, turnId: string): Conversation
  undoChanges(conversationId: string, turnId: string): Conversation
  discardChanges(conversationId: string, turnId: string): Conversation
}
export type RequestName = keyof Requests

export const REQUEST_NAMES: RequestName[] = [
  'getState', 'connect', 'disconnect', 'listModels', 'setModels', 'setStrengths', 'setLead', 'setCheckWork',
  'findOllama', 'findAgents', 'listConversations', 'getConversation', 'deleteConversation', 'chooseFolder', 'send', 'stop',
  'applyChanges', 'undoChanges', 'discardChanges'
]

export interface RunMessage {
  conversationId: string
  turnId: string
  events: RunEvent[]
}
export const RUN_CHANNEL = 'run-events'

export type Bridge = {
  [K in RequestName]: (...args: Parameters<Requests[K]>) => Promise<Result<ReturnType<Requests[K]>>>
} & { onRun(listener: (message: RunMessage) => void): () => void }
