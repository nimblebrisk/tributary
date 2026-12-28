import type { z } from 'zod'
import type { TokenCount } from '@shared/prices'
import type { ModelOption } from '@shared/types'

export interface ImageFile {
  name: string
  type: 'image/png' | 'image/jpeg'
  /** Base64. */
  data: string
}

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  /** Only on the user's messages. */
  images?: ImageFile[] | undefined
}

export const dataURL = ({ type, data }: ImageFile): string => `data:${type};base64,${data}`

/** Names each message's images in its text instead, for a model that can't look at them. */
export function withoutImages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map(({ role, content, images = [] }) => ({
    role, content: [...images.map(({ name }) => `[The user attached an image, "${name}", which you can't see.]`), content].join('\n\n')
  }))
}

/** Something a model can ask the app to do partway through a reply. */
export interface Tool {
  name: string
  description: string
  input: z.ZodType
  run(input: never): Promise<string>
}

/** A private copy of the attached folder, for providers that edit files with their own tools. */
export interface Checkout {
  dir: string
  /** Brings the edits into the draft. Returns notes for the user about anything left out. */
  collect(): Promise<string[]>
  remove(): Promise<void>
}

/** What one step of a request used. */
export interface Usage extends TokenCount {
  /** Dollars, if the provider says. Otherwise it's worked out from the tokens. */
  cost?: number | null | undefined
  /** The model that did the work, if it isn't the one that was asked for. */
  model?: string | undefined
}

export interface GenerateRequest {
  model: string
  system: string
  messages: ChatMessage[]
  maxOutput: number | null
  signal: AbortSignal
  /** Ask for JSON in this shape. Callers must still validate the text they get back. */
  schema?: { name: string; shape: z.ZodType }
  /** Getting this right is worth a wait, so let the model think first even when it's filling in a form. */
  careful?: boolean
  /** The provider runs these as the model asks, and returns once the model has finished. */
  tools?: Tool[]
  /** The alternative to `tools`, for agents that bring their own. */
  checkOut?: () => Promise<Checkout>
  /** Reports what an agent did with its own tools. */
  onActivity?: (text: string) => void
  onText?: (text: string) => void
  /** Called whenever anything arrives, even if it isn't text. */
  onSign?: () => void
  /** Milliseconds of silence to put up with, if not the usual. Ignored by models that run locally. */
  patience?: number
  /** Called before each step. Throws if there shouldn't be another. */
  onStep?: () => void
  onUsage?: (usage: Usage) => void
}

export interface GenerateResult {
  text: string
  /** The reply hit the model's length limit. */
  truncated: boolean
  /** Set when the provider answered with a different model than the one requested. */
  servedBy?: string
  /** Anything else the user should know about this result. */
  notes?: string[]
}

export interface Provider {
  /** Also serves as the connection check: throws a ProviderError if the key or server is bad. */
  listModels(): Promise<ModelOption[]>
  generate(request: GenerateRequest): Promise<GenerateResult>
}

export type ProviderErrorKind = 'auth' | 'billing' | 'rate' | 'refused' | 'missing' | 'offline' | 'limit' | 'other'

/** A provider failure with a message written for the person using the app. */
export class ProviderError extends Error {
  constructor(readonly kind: ProviderErrorKind, message: string) {
    super(message)
    this.name = 'ProviderError'
  }
  /** A refusal is a decision, not an outage, so it is shown rather than shopped to another provider. */
  get canHandOff(): boolean {
    return this.kind !== 'refused'
  }
}

/** For when there's no key to send, so blaming the key would be misleading. */
export const missingKey = (label: string): ProviderError =>
  new ProviderError('auth', `${label} needs an API key, and none is saved. Connect it under Team with its key.`)

export function errorFromStatus(label: string, status: number | undefined, detail: string): ProviderError {
  // Gemini reports a bad key as a 400, not a 401.
  if (status === 400 && /api key/i.test(detail)) return errorFromStatus(label, 401, detail)
  switch (status) {
    case undefined:
      return new ProviderError('offline', `Couldn't reach ${label}. Check your connection and that the server is running.`)
    case 401:
    case 403:
      return new ProviderError('auth', `${label} didn't accept the API key.`)
    case 402:
      return new ProviderError('billing', `Your ${label} account is out of credit.`)
    case 404:
      return new ProviderError('missing', `${label} couldn't find that model or address.`)
    case 429:
      return new ProviderError('rate', `${label} is limiting requests right now, or your quota is used up.`)
    default:
      if (status >= 500) return new ProviderError('offline', `${label} is having problems (error ${status}).`)
      return new ProviderError('other', `${label} returned an error: ${detail}`)
  }
}
