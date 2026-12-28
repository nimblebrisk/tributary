import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { Readable, Writable } from 'node:stream'
import * as acp from '@agentclientprotocol/sdk'
import { APP_NAME } from '@shared/brand'
import type { Connection, ModelOption } from '@shared/types'
import { KNOWN_AGENTS, RULED_AGENT } from '../agents/known'
import { findProgram, launch, shutDown, splitCommand, type AgentProcess } from '../agents/launch'
import { FileProblem } from '../files/folder'
import { Reply } from './steps'
import { ProviderError, withoutImages, type GenerateRequest, type GenerateResult, type Provider, type Usage } from './types'

const START_TIMEOUT = 60_000
/** How long an agent may take to load its settings, with our rules among them. */
const SETTINGS_PATIENCE = 20_000
const STOP_GRACE = 1000
const DEFAULT_MODEL = 'default'
const SIGN_IN_NEEDED = -32000

type ToolCall = Partial<Omit<acp.ToolCallUpdate, 'toolCallId'>>

interface Session {
  context: acp.ClientContext
  id: string
  model: { configId: string; current: string; options: ModelOption[] } | null
  takesImages: boolean
}

interface Handlers {
  /** Whether it may change files in the folder it was given. */
  canEdit: boolean
  /** The model it will be asked to use. */
  model?: string
  onText?(text: string): void
  onTool?(call: ToolCall): void
  onBlocked?(what: string): void
  /** Called for every message about its progress, whatever it says. */
  onSign?: (() => void) | undefined
  /** Dollars so far, if the agent keeps count. */
  onCost?(dollars: number): void
}

/**
 * A coding agent installed on this computer, reached over the Agent Client Protocol. It runs
 * its own tools, so it works on a copy of the folder instead of getting Tributary's.
 */
export class AgentProvider implements Provider {
  constructor(private readonly connection: Connection, private readonly scratch: string, private readonly patience = SETTINGS_PATIENCE) {}

  private get label(): string {
    return this.connection.label
  }

  private get signInHint(): string {
    const { kind } = this.connection
    return kind === 'opencode' || kind === 'kilo' ? ` Run "${KNOWN_AGENTS[kind].signIn}" in a terminal, then try again.` : ' Sign in to it, then try again.'
  }

  async listModels(): Promise<ModelOption[]> {
    const models = await this.inEmptyFolder((dir) =>
      this.withSession(dir, { canEdit: false }, AbortSignal.timeout(START_TIMEOUT), async ({ model }) =>
        model?.options ?? [{ id: DEFAULT_MODEL, name: this.label, maxOutput: null }]
      )
    )
    if (models.length === 0) throw new ProviderError('auth', `${this.label} has no models to use yet.${this.signInHint}`)
    return models
  }

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    if (!request.checkOut) return this.inEmptyFolder((dir) => this.prompt(request, dir, false))
    let checkout
    try {
      checkout = await request.checkOut()
      const result = await this.prompt(request, checkout.dir, true)
      return { ...result, notes: await checkout.collect() }
    } catch (error) {
      if (error instanceof FileProblem) throw new ProviderError('other', error.message)
      throw error
    } finally {
      await checkout?.remove()
    }
  }

  private async prompt(request: GenerateRequest, dir: string, canEdit: boolean): Promise<GenerateResult> {
    const reply = new Reply(request.onText)
    let blocked: string | null = null
    let cost: number | undefined
    const handlers: Handlers = {
      canEdit,
      model: request.model,
      onSign: request.onSign,
      onText: (text) => reply.add(text),
      onTool: (call) => {
        reply.nextStep()
        const text = call.status === 'completed' ? describe(call, dir) : null
        if (text) request.onActivity?.(text)
      },
      onBlocked: (what) => { blocked = what },
      onCost: (dollars) => { cost = dollars }
    }
    return this.withSession(dir, handlers, request.signal, async ({ context, id, model, takesImages }) => {
      if (!takesImages && request.messages.at(-1)?.images?.length) throw new ProviderError('other', `${this.label} can't look at images.`)
      if (model && request.model !== DEFAULT_MODEL && request.model !== model.current) {
        if (!model.options.some((option) => option.id === request.model)) {
          throw new ProviderError('missing', `${this.label} no longer offers that model. Choose another under Team.`)
        }
        await context.request('session/set_config_option', { sessionId: id, configId: model.configId, value: request.model })
      }
      const cancel = (): void => void context.notify('session/cancel', { sessionId: id }).catch(() => {})
      request.signal.addEventListener('abort', cancel, { once: true })
      const prompt: acp.ContentBlock[] = [
        ...(takesImages ? request.messages : []).flatMap(({ images = [] }) =>
          images.map(({ type, data }) => ({ type: 'image' as const, mimeType: type, data }))),
        { type: 'text', text: promptText(takesImages ? request : { ...request, messages: withoutImages(request.messages) }, canEdit) }
      ]
      request.onStep?.()
      const { stopReason, ...rest } = await context.request('session/prompt', {
        sessionId: id, prompt
      })
      request.signal.removeEventListener('abort', cancel)
      const usage = usageOf(rest)
      if (usage || cost !== undefined) request.onUsage?.({ input: 0, output: 0, ...usage, cost })
      request.signal.throwIfAborted()

      if (stopReason === 'refusal') throw new ProviderError('refused', `${this.label} declined this request.`)
      if (stopReason === 'cancelled') {
        throw new ProviderError('other', `${this.label} stopped${blocked ? ` after it wasn't allowed to ${blocked}` : ' early'}.`)
      }
      return { text: reply.text, truncated: stopReason !== 'end_turn' }
    })
  }

  /** Starts the agent in `dir`, runs `use`, and always shuts it down again. */
  private async withSession<T>(dir: string, handlers: Handlers, signal: AbortSignal, use: (session: Session) => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    const { kind, command = '' } = this.connection
    const known = kind === 'opencode' || kind === 'kilo' ? KNOWN_AGENTS[kind] : null
    const [name = '', ...args] = known ? [known.program, ...known.args] : splitCommand(command)
    const program = await findProgram(name)
    if (!program) throw new ProviderError('missing', `${this.label} isn't installed, or couldn't be found.`)
    if (known) await writeFile(join(dir, known.rulesFile), JSON.stringify(known.rules(handlers.canEdit), null, 2))

    const child = launch(program, args, dir, known?.env)
    let lastWords = ''
    child.stderr.on('data', (chunk: Buffer) => { lastWords = (lastWords + chunk.toString()).slice(-4000) })
    const stopped = new Promise<never>((_, reject) => {
      child.once('error', reject)
      child.stdin.on('error', () => {}) // Writing to an agent that has closed. Its exit is reported below.
      child.once('close', () => reject(new ProviderError('offline', `${this.label} closed unexpectedly. ${reasonIn(lastWords)}`.trim())))
      // A stopped agent gets a moment to hear about it and finish what it's writing.
      signal.addEventListener('abort', () => setTimeout(() => reject(signal.reason), STOP_GRACE), { once: true })
    })
    stopped.catch(() => {})

    try {
      const work = clientFor(dir, handlers).connectWith(streamOf(child), async (context) => {
        const { agentCapabilities, agentInfo } = await context.request('initialize', {
          protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: APP_NAME.toLowerCase(), version: '0' }
        })
        const version = agentInfo?.version ?? ''
        if (known && Number.parseInt(version.replace(/^v/, '')) !== known.testedMajor) {
          throw new ProviderError('other', `${APP_NAME} works with ${this.label} version ${known.testedMajor}, but found ${version || 'an unknown version'}. It can't be sure of keeping other versions within bounds.`)
        }
        const open = () => context.request('session/new', { cwd: dir, mcpServers: [] })
        // These sessions belong to this app, so don't leave them in the agent's own history.
        const forget = async (sessionId: string): Promise<void> => {
          if (agentCapabilities?.sessionCapabilities?.delete) {
            await Promise.race([context.request('session/delete', { sessionId }).catch(() => {}), wait(STOP_GRACE)])
          }
        }
        const isRuled = (): boolean => !known || currentChoice(configOptions ?? [], 'mode') === RULED_AGENT
        const hasModel = (): boolean => {
          const model = modelsIn(configOptions ?? [])
          return !known || !model || !handlers.model || [DEFAULT_MODEL, model.current, ...model.options.map(({ id }) => id)].includes(handlers.model)
        }
        let { sessionId, configOptions } = await open()
        // On a slow or busy computer, opencode answers before it has read its settings. Ask again until it has.
        for (const end = Date.now() + this.patience; !(isRuled() && hasModel()) && Date.now() < end;) {
          await forget(sessionId)
          await wait(500)
          signal.throwIfAborted()
          ;({ sessionId, configOptions } = await open())
        }
        if (!isRuled()) {
          await forget(sessionId)
          throw new ProviderError('other', `${this.label} didn't accept ${APP_NAME}'s safety rules, so it wasn't given any work.`)
        }
        try {
          return await use({ context, id: sessionId, model: modelsIn(configOptions ?? []), takesImages: agentCapabilities?.promptCapabilities?.image === true })
        } finally {
          await forget(sessionId)
        }
      })
      work.catch(() => {})
      return await Promise.race([work, stopped])
    } catch (error) {
      if (signal.aborted) throw signal.reason?.name === 'TimeoutError' ? this.translate(signal.reason) : signal.reason
      if (error instanceof ProviderError || error instanceof acp.RequestError) throw this.translate(error)
      // The connection drops just before the process ends, and the process says why.
      throw this.translate(await Promise.race([stopped.catch((cause: unknown) => cause), wait(STOP_GRACE).then(() => error)]))
    } finally {
      await shutDown(child)
    }
  }

  private async inEmptyFolder<T>(use: (dir: string) => Promise<T>): Promise<T> {
    await mkdir(this.scratch, { recursive: true })
    const dir = await mkdtemp(join(await realpath(this.scratch), 'empty-'))
    try {
      return await use(dir)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  private translate(error: unknown): ProviderError {
    if (error instanceof ProviderError) return error
    if (error instanceof Error && error.name === 'TimeoutError') return new ProviderError('offline', `${this.label} took too long to start.`)
    if (error instanceof acp.RequestError && error.code === SIGN_IN_NEEDED) {
      return new ProviderError('auth', `${this.label} isn't signed in.${this.signInHint}`)
    }
    return new ProviderError('other', `${this.label} had a problem: ${detailOf(error)}`)
  }
}

/** Our side of the conversation: takes in progress, and answers when the agent asks permission. */
function clientFor(dir: string, handlers: Handlers): acp.ClientApp {
  const calls = new Map<string, ToolCall>()
  const merge = ({ toolCallId, ...update }: acp.ToolCallUpdate): ToolCall => {
    const present = Object.fromEntries(Object.entries(update).filter(([, value]) => value != null))
    const call = { ...calls.get(toolCallId), ...present }
    calls.set(toolCallId, call)
    return call
  }
  return acp
    .client({ name: APP_NAME })
    .onNotification('session/update', ({ params: { update } }) => {
      handlers.onSign?.()
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') handlers.onText?.(update.content.text)
      if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') handlers.onTool?.(merge(update))
      if (update.sessionUpdate === 'usage_update' && update.cost?.currency === 'USD') handlers.onCost?.(update.cost.amount)
    })
    .onRequest('session/request_permission', ({ params: { toolCall, options } }) => {
      const call = merge(toolCall)
      const allowed = isAllowed(call, dir, handlers.canEdit)
      if (!allowed) handlers.onBlocked?.(call.kind === 'execute' ? 'run a command' : (call.title ?? 'do something').slice(0, 120))
      const option = options.find(({ kind }) => kind === (allowed ? 'allow_once' : 'reject_once'))
      return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } }
    })
}

/** The last thing a program said that isn't part of a stack trace. */
const reasonIn = (output: string): string =>
  output.split('\n').map((line) => line.trim()).findLast((line) => line !== '' && !line.startsWith('at '))?.slice(0, 300) ?? ''

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const streamOf = (child: AgentProcess): acp.Stream =>
  acp.ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>)

/** JSON-RPC errors often say only "Internal error", with the useful part in their data. */
function detailOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const data = error instanceof acp.RequestError ? (error.data as { details?: unknown; message?: unknown } | undefined) : undefined
  const more = [data?.details, data?.message].find((value) => typeof value === 'string')
  return String(more ?? error.message).slice(0, 300)
}

/** What an option such as the mode is set to. */
function currentChoice(options: acp.SessionConfigOption[], category: string): string | null {
  const option = options.find((entry) => entry.category === category || entry.id === category)
  return option?.type === 'select' ? option.currentValue : null
}

function modelsIn(options: acp.SessionConfigOption[]): Session['model'] {
  const option = options.find(({ id, category }) => category === 'model' || id === 'model')
  if (option?.type !== 'select') return null
  const choices = option.options.flatMap((entry) => ('options' in entry ? entry.options : [entry]))
  return {
    configId: option.id, current: option.currentValue,
    options: choices.map(({ value, name }) => ({ id: value, name: name.slice(0, 120), maxOutput: null }))
  }
}

/** Where a tool call points, relative to the agent's folder. Null if any of it is outside, or it doesn't say. */
function placesIn(call: ToolCall, dir: string): string[] | null {
  const places = (call.locations ?? []).map(({ path }) => relative(dir, isAbsolute(path) ? path : join(dir, path)))
  const outside = places.some((place) => place === '..' || place.startsWith(`..${sep}`) || isAbsolute(place))
  return places.length === 0 || outside ? null : places.map((place) => place.split(sep).join('/'))
}

/** Answers an agent that asks first. Only looking around and editing inside its own copy are fine. */
export function isAllowed(call: ToolCall, dir: string, canEdit: boolean): boolean {
  if (call.kind === 'think') return true
  const changes = call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move'
  if (!(call.kind === 'read' || call.kind === 'search' || (changes && canEdit))) return false
  return placesIn(call, dir) !== null
}

function describe(call: ToolCall, dir: string): string | null {
  const place = placesIn(call, dir)?.[0]
  switch (call.kind) {
    case 'read': return place ? `Read ${place}` : null
    case 'edit': return place ? `Edited ${place}` : null
    case 'search': return 'Searched the files'
    case 'think': return null
    default: return call.title?.slice(0, 120) ?? null
  }
}

function promptText({ system, messages }: GenerateRequest, canEdit: boolean): string {
  const earlier = messages.slice(0, -1).map(({ role, content }) => `<${role}>\n${content}\n</${role}>`)
  return [
    `<instructions>\n${system}${canEdit ? '' : '\nThere are no files to work with here. Reply in text.'}\n</instructions>`,
    ...(earlier.length > 0 ? [`<conversation_so_far>\n${earlier.join('\n')}\n</conversation_so_far>`] : []),
    messages.at(-1)?.content ?? ''
  ].join('\n\n')
}

/** Token counts are an extra that only some agents send. Cached tokens and thinking come separately. */
function usageOf(response: object): Usage | null {
  const { usage } = response as { usage?: Record<string, unknown> | null }
  if (!usage) return null
  const count = (name: string): number => {
    const value = usage[name]
    return typeof value === 'number' && value > 0 ? value : 0
  }
  const cacheRead = count('cachedReadTokens')
  const cacheWrite = count('cachedWriteTokens')
  return { input: count('inputTokens') + cacheRead + cacheWrite, output: count('outputTokens') + count('thoughtTokens'), cacheRead, cacheWrite }
}
