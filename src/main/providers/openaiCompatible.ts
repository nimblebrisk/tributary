import OpenAI from 'openai'
import { zodResponseFormat } from 'openai/helpers/zod'
import type { ModelOption, ProviderKind } from '@shared/types'
import { jsonSchema, MAX_STEPS, parseArguments, Reply, runTool } from './steps'
import { dataURL, errorFromStatus, missingKey, ProviderError, type ChatMessage, type GenerateRequest, type GenerateResult, type Provider } from './types'

type Message = OpenAI.ChatCompletionMessageParam
type ToolCall = OpenAI.ChatCompletionMessageFunctionToolCall

/** Models that show up in /models lists but can't hold a text conversation. */
export const NOT_CHAT = /(embed|whisper|tts|transcribe|realtime|audio|image|imagen|dall-e|sora|veo|moderation|rerank|guard|lyria)/i

/** Covers Gemini, OpenRouter and any other server that speaks the Chat Completions format. */
export class OpenAICompatibleProvider implements Provider {
  protected readonly client: OpenAI

  constructor(
    private readonly kind: ProviderKind,
    protected readonly label: string,
    baseURL: string,
    private readonly apiKey: string
  ) {
    // The nulls stop the SDK from sending the user's OPENAI_* environment settings to other servers.
    this.client = new OpenAI({ apiKey: apiKey || 'not-needed', baseURL, organization: null, project: null })
  }

  async listModels(): Promise<ModelOption[]> {
    try {
      // OpenRouter's model list is public, so it can't tell us whether the key works.
      if (this.kind === 'openrouter') await this.client.get('/key')
      const models: ModelOption[] = []
      for await (const model of this.client.models.list()) {
        const id = model.id.replace(/^models\//, '')
        if (NOT_CHAT.test(id)) continue
        // OpenRouter says more about each model than the usual format does.
        const { name, architecture } = model as { name?: unknown; architecture?: { input_modalities?: unknown } }
        const takes = architecture?.input_modalities
        models.push({
          id, name: typeof name === 'string' ? name : id, maxOutput: null, ...(Array.isArray(takes) && { images: takes.includes('image') })
        })
      }
      return models
    } catch (error) {
      throw this.translate(error)
    }
  }

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    try {
      return await this.converse(request, true)
    } catch (error) {
      // Some servers reject JSON schemas. The prompt also describes the format, so try without.
      if (request.schema && error instanceof OpenAI.APIError && (error.status === 400 || error.status === 422)) {
        try {
          return await this.converse(request, false)
        } catch (second) {
          throw this.translate(second)
        }
      }
      throw this.translate(error)
    }
  }

  /** Runs one reply to the end, including any tools the model asks for along the way. */
  protected async converse(request: GenerateRequest, useSchema: boolean): Promise<GenerateResult> {
    const { tools, signal } = request
    const messages: Message[] = [{ role: 'system', content: request.system }, ...request.messages.map(toParam)]
    const reply = new Reply(request.onText)

    for (let step = 1; ; step++) {
      request.onStep?.()
      const stream = await this.client.chat.completions.create(
        {
          model: request.model,
          messages,
          stream: true,
          stream_options: { include_usage: true },
          ...(useSchema && request.schema && { response_format: zodResponseFormat(request.schema.shape, request.schema.name) }),
          ...(tools && {
            tools: tools.map((tool) => ({
              type: 'function' as const,
              function: { name: tool.name, description: tool.description, parameters: jsonSchema(tool) }
            })),
            tool_choice: step > MAX_STEPS ? ('none' as const) : ('auto' as const)
          })
        },
        { signal }
      )
      reply.nextStep()
      const calls = new ToolCalls()
      const reasoning = new Reasoning()
      let content = ''
      let finish: string | null = null
      let usage: OpenAI.CompletionUsage | undefined
      for await (const chunk of stream) {
        request.onSign?.()
        usage = chunk.usage ?? usage // Some servers send a running total with every piece.
        const choice = chunk.choices[0]
        if (!choice) continue
        if (choice.delta.refusal) finish = 'content_filter'
        if (choice.delta.content) {
          content += choice.delta.content
          reply.add(choice.delta.content)
        }
        calls.add(choice.delta.tool_calls)
        reasoning.add(choice.delta)
        if (choice.finish_reason && finish !== 'content_filter') finish = choice.finish_reason
      }
      if (usage) {
        const { prompt_tokens: input, completion_tokens, total_tokens, prompt_tokens_details: details } = usage
        const { cost } = usage as { cost?: unknown } // OpenRouter says what it charged.
        request.onUsage?.({
          input, cacheRead: details?.cached_tokens, cacheWrite: details?.cache_write_tokens,
          // Gemini counts its thinking only in the total, but charges for it as output.
          output: Math.max(completion_tokens, (total_tokens ?? 0) - input),
          ...(typeof cost === 'number' && { cost })
        })
      }
      signal.throwIfAborted()
      if (finish === 'content_filter') {
        throw new ProviderError('refused', `${this.label} declined this request for safety reasons.`)
      }
      // Without a finish reason the connection dropped partway, so the text can't be trusted as complete.
      if (finish === null) throw new ProviderError('offline', `${this.label} stopped responding partway through.`)
      if (calls.all.length === 0 || !tools) return { text: reply.text, truncated: finish === 'length' }
      if (finish === 'length') throw new ProviderError('other', `${this.label} was cut off partway through a change.`)

      messages.push({ role: 'assistant', content: content || null, tool_calls: calls.all, ...reasoning.fields })
      for (const call of calls.all) {
        const { text } = await runTool(tools, call.function.name, parseArguments(call.function.arguments))
        messages.push({ role: 'tool', tool_call_id: call.id, content: text })
      }
    }
  }

  private translate(error: unknown): unknown {
    if (error instanceof ProviderError || error instanceof OpenAI.APIUserAbortError) return error
    if (error instanceof OpenAI.APIConnectionError) return errorFromStatus(this.label, undefined, '')
    if (error instanceof OpenAI.APIError) {
      const problem = errorFromStatus(this.label, error.status, error.message)
      return problem.kind === 'auth' && !this.apiKey ? missingKey(this.label) : problem
    }
    return error
  }
}

function toParam({ role, content, images = [] }: ChatMessage): Message {
  if (role === 'assistant' || images.length === 0) return { role, content }
  return {
    role,
    content: [
      ...images.map((image) => ({ type: 'image_url' as const, image_url: { url: dataURL(image) } })),
      { type: 'text' as const, text: content }
    ]
  }
}

/**
 * Joins tool calls that arrive in pieces. Extra fields are kept and sent back as they came,
 * because some servers need them: Gemini rejects the next step if its signature is missing.
 */
class ToolCalls {
  readonly all: ToolCall[] = []
  private readonly open = new Map<number, ToolCall>()

  add(pieces: OpenAI.ChatCompletionChunk.Choice.Delta.ToolCall[] | undefined): void {
    for (const { index = 0, function: details, ...rest } of pieces ?? []) {
      let call = this.open.get(index)
      // Some servers give every parallel call the same index, so a new id also means a new call.
      if (!call || (rest.id && call.id && rest.id !== call.id)) {
        call = { id: `call_${this.all.length}_${crypto.randomUUID()}`, type: 'function', function: { name: '', arguments: '' } }
        if (rest.id) call.id = rest.id
        this.open.set(index, call)
        this.all.push(call)
      }
      const { name, arguments: text, ...extra } = details ?? {}
      Object.assign(call, present(rest))
      Object.assign(call.function, present(extra))
      if (name) call.function.name = name
      call.function.arguments += text ?? ''
    }
  }
}

/** Reasoning that some servers send as extra fields and expect to get back between tool calls. */
class Reasoning {
  readonly fields: { reasoning_content?: string; reasoning_details?: unknown[] } = {}

  add(delta: object): void {
    const { reasoning_content: text, reasoning_details: details } = delta as { reasoning_content?: unknown; reasoning_details?: unknown }
    if (typeof text === 'string') this.fields.reasoning_content = (this.fields.reasoning_content ?? '') + text
    if (Array.isArray(details)) this.fields.reasoning_details = [...(this.fields.reasoning_details ?? []), ...details]
  }
}

const present = (fields: object): object => Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null && value !== ''))
