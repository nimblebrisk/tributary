import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { costOf, isFree, priceOf, type TokenCount } from '@shared/prices'
import { isAgent } from '@shared/providers'
import type { Connection, Member, SpendingEntry, SpendingSummary } from '@shared/types'
import { ProviderError, type GenerateRequest, type GenerateResult, type Provider, type Usage } from './providers/types'
import { readJson, writeJson } from './store'

const EntrySchema = z.object({ name: z.string(), provider: z.string(), cost: z.number(), input: z.number(), output: z.number(), unpriced: z.number() })
const LedgerSchema = z.object({ version: z.literal(1), months: z.record(z.string(), z.record(z.string(), EntrySchema)) })
type Ledger = z.infer<typeof LedgerSchema>

/** Months start and end by the clock on this computer. */
const monthOf = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`

/** Rough tokens in text, for when a provider doesn't get to say. */
const CHARACTERS_PER_TOKEN = 4
const TOKENS_PER_IMAGE = 1500

/** What each model has cost, month by month. Kept apart from conversations, so deleting one doesn't change it. */
export class Spending {
  private ledger: Ledger = { version: 1, months: {} }
  private readonly path: string
  private saving: Promise<void> = Promise.resolve()
  private isSaveDue = false

  constructor(root: string, private readonly now: () => Date = () => new Date()) {
    this.path = join(root, 'spending.json')
  }

  async load(): Promise<void> {
    const raw = await readJson(this.path)
    if (raw === undefined) return
    const parsed = LedgerSchema.safeParse(raw)
    if (parsed.success) this.ledger = parsed.data
    // Keep an unreadable file aside instead of overwriting it.
    else await rename(this.path, `${this.path}.unreadable`)
  }

  /** `cost` is null if it isn't known. */
  add(member: Member, provider: string, { input, output }: TokenCount, cost: number | null): void {
    const month = (this.ledger.months[monthOf(this.now())] ??= {})
    const entry = month[member.id] ?? { name: member.name, provider, cost: 0, input: 0, output: 0, unpriced: 0 }
    month[member.id] = {
      name: member.name, provider,
      cost: entry.cost + (cost ?? 0), input: entry.input + input, output: entry.output + output, unpriced: entry.unpriced + (cost === null ? 1 : 0)
    }
    this.save()
  }

  summary(): SpendingSummary {
    const month = monthOf(this.now())
    const entries = Object.entries(this.ledger.months[month] ?? {}).map(([memberId, entry]): SpendingEntry => ({ memberId, ...entry }))
    return { month, total: entries.reduce((sum, { cost }) => sum + cost, 0), entries: entries.toSorted((a, b) => b.cost - a.cost) }
  }

  hasReached(limit: number | null): boolean {
    return limit !== null && this.summary().total >= limit
  }

  /** Resolves once everything is on disk. */
  async finishSaving(): Promise<void> {
    await this.saving
  }

  /** Many requests can finish close together, so ones that are waiting to be saved share a write. */
  private save(): void {
    if (this.isSaveDue) return
    this.isSaveDue = true
    this.saving = this.saving.then(() => {
      this.isSaveDue = false
      return writeJson(this.path, this.ledger)
    }).catch(() => {}) // A full disk shouldn't stop an answer. The next write tries again.
  }
}

export const limitMessage = (limit: number): string =>
  `You’ve reached your spending limit of $${limit.toFixed(2)} for this month. You can change it under Team > Spending.`

/** Whether a member may be given work once the limit is reached. A model with no known price may not be free. */
export const isKnownFree = ({ kind }: Connection, { model }: Member): boolean => isFree(priceOf(kind, model))

/** Runs a request, recording what it costs, and stops it between steps if the limit is reached. */
export async function generateWithin(
  provider: Provider, connection: Connection, member: Member, spending: Spending, limit: () => number | null, request: GenerateRequest
): Promise<GenerateResult> {
  const { kind, label } = connection
  const free = isKnownFree(connection, member)
  /** A step that has been sent, but whose usage hasn't been reported. */
  let waiting = false
  let written = 0

  const report = (usage: Usage): void => {
    waiting = false
    const price = priceOf(kind, usage.model ?? member.model)
    // An agent says 0 for a plan the user has signed in with, but also for a model it has no price for.
    const isGuess = isAgent(kind) && usage.cost === 0 && price === null
    const cost = isGuess ? null : usage.cost ?? (price && costOf(price, usage))
    spending.add(member, label, usage, cost)
    request.onUsage?.({ ...usage, cost })
  }
  /**
   * Being stopped or cut off can still cost money, but then nobody says how much. A request that
   * was turned away before it wrote anything costs nothing.
   */
  const estimate = (): void => {
    if (!waiting) return
    // An agent makes requests of its own that can't be seen from here.
    if (isAgent(kind)) report({ input: 0, output: 0, cost: free ? 0 : null })
    else report({ input: tokensIn(request), output: Math.ceil(written / CHARACTERS_PER_TOKEN) })
  }

  let completed = false
  try {
    const result = await provider.generate({
      ...request,
      onStep: () => {
        if (written > 0) estimate()
        const most = limit()
        if (!free && most !== null && spending.hasReached(most)) throw new ProviderError('limit', limitMessage(most))
        waiting = true
        written = 0
      },
      onUsage: report,
      onText: (text) => {
        written += text.length
        request.onText?.(text)
      }
    })
    completed = true
    return result
  } finally {
    if (completed || written > 0 || request.signal.aborted) estimate()
  }
}

function tokensIn({ system, messages }: GenerateRequest): number {
  const characters = messages.reduce((sum, { content }) => sum + content.length, system.length)
  const images = messages.reduce((sum, message) => sum + (message.images?.length ?? 0), 0)
  return Math.ceil(characters / CHARACTERS_PER_TOKEN) + images * TOKENS_PER_IMAGE
}
