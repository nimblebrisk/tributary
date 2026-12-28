import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import type { ModelOption } from '@shared/types'
import { jsonSchema, MAX_STEPS, Reply, runTool } from './steps'
import { errorFromStatus, ProviderError, type GenerateRequest, type GenerateResult, type Provider } from './types'

type Content = Anthropic.Beta.BetaContentBlock[]

/**
 * These models can decline a request through a safety check that sometimes misfires on
 * harmless work. `fallbacks: "default"` lets Anthropic retry on another Claude model in the
 * same call. The reply is billed at the rate of the model that wrote it.
 */
const HAS_SERVER_FALLBACK = new Set([
  'claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-6', 'claude-opus-5-5',
  'claude-opus-5', 'claude-sonnet-5-6', 'claude-sonnet-5-5'
])

const MAX_OUTPUT = 64_000

export class AnthropicProvider implements Provider {
  private readonly client: Anthropic

  constructor(private readonly label: string, baseURL: string, apiKey: string) {
    this.client = new Anthropic({ apiKey, baseURL })
  }

  async listModels(): Promise<ModelOption[]> {
    try {
      const models: ModelOption[] = []
      for await (const model of this.client.models.list()) {
        if (model.lifecycle === 'retired') continue
        models.push({ id: model.id, name: model.display_name, maxOutput: model.max_tokens, images: model.capabilities?.image_input.supported })
      }
      return models
    } catch (error) {
      throw this.translate(error)
    }
  }

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    const { model, signal, tools } = request
    const messages: Anthropic.Beta.BetaMessageParam[] = request.messages.map(({ role, content, images = [] }) => ({
      role,
      content: images.length === 0 ? content : [
        ...images.map(({ type, data }) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: type, data } })),
        { type: 'text' as const, text: content }
      ]
    }))
    const reply = new Reply(request.onText)
    let servedBy: string | undefined
    try {
      for (let step = 1; ; step++) {
        request.onStep?.()
        const stream = this.client.beta.messages.stream(
          {
            model,
            max_tokens: Math.min(request.maxOutput ?? 32_000, MAX_OUTPUT),
            system: request.system,
            messages,
            ...(HAS_SERVER_FALLBACK.has(model) && {
              betas: ['server-side-fallback-2026-07-01'],
              fallbacks: 'default' as const
            }),
            ...(request.schema && { output_config: { format: plainFormat(request.schema.shape) } }),
            ...(tools && {
              // Tool inputs aren't streamed early (eager_input_streaming), because the app doesn't
              // show them and the API checks them when they arrive whole.
              tools: tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: jsonSchema(tool) })),
              tool_choice: { type: step > MAX_STEPS ? ('none' as const) : ('auto' as const) },
              // Each step sends the whole exchange again, so reuse what was already processed.
              cache_control: { type: 'ephemeral' as const }
            })
          },
          { signal }
        )
        reply.nextStep()
        stream.on('text', (text) => reply.add(text))
        stream.on('streamEvent', () => request.onSign?.())
        const message = await stream.finalMessage()

        const { usage } = message
        const cacheRead = usage.cache_read_input_tokens ?? 0
        const cacheWrite = usage.cache_creation_input_tokens ?? 0
        if (message.content.some((block) => block.type === 'fallback')) servedBy = message.model
        request.onUsage?.({ input: usage.input_tokens + cacheRead + cacheWrite, output: usage.output_tokens, cacheRead, cacheWrite, model: servedBy })

        // Read as a string: the API can add stop reasons the SDK has no type for yet.
        const stop: string | null = message.stop_reason
        if (stop === 'refusal') {
          throw new ProviderError('refused', `${this.label} declined this request for safety reasons.`)
        }
        if (stop === 'schema_enforcement_failed') {
          throw new ProviderError('other', `${this.label} couldn't produce the requested format.`)
        }
        const content = withoutDeclinedWork(message.content)
        const calls = content.filter((block) => block.type === 'tool_use')
        if (stop !== 'tool_use' || !tools) {
          // A tool call that was cut off can look complete, so never run one from an unfinished reply.
          if (calls.length > 0) throw new ProviderError('other', `${this.label} was cut off partway through a change.`)
          const truncated = stop === 'max_tokens' || stop === 'model_context_window_exceeded'
          return { text: reply.text, truncated, ...(servedBy && { servedBy }) }
        }

        const results: Anthropic.Beta.BetaToolResultBlockParam[] = []
        for (const call of calls) {
          const { text, failed } = await runTool(tools, call.name, call.input)
          results.push({ type: 'tool_result', tool_use_id: call.id, content: text, is_error: failed })
        }
        signal.throwIfAborted()
        messages.push({ role: 'assistant', content }, { role: 'user', content: results })
      }
    } catch (error) {
      throw this.translate(error)
    }
  }

  private translate(error: unknown): unknown {
    if (error instanceof ProviderError || error instanceof Anthropic.APIUserAbortError) return error
    if (error instanceof Anthropic.APIConnectionError) return errorFromStatus(this.label, undefined, '')
    if (error instanceof Anthropic.APIError) return errorFromStatus(this.label, error.status, error.message)
    return error
  }
}

/** The helper's format object also parses and throws; keep only the wire fields, since callers validate. */
function plainFormat(shape: Parameters<typeof zodOutputFormat>[0]) {
  const { type, schema } = zodOutputFormat(shape)
  return { type, schema }
}

/**
 * When a fallback model takes over mid-reply, the API wants the first model's thinking and tool
 * calls left out of what is sent back. The `fallback` marker itself has to stay in place.
 */
function withoutDeclinedWork(content: Content): Content {
  const handover = content.findLastIndex((block) => block.type === 'fallback')
  return content.filter((block, i) => i >= handover || !['thinking', 'redacted_thinking', 'tool_use'].includes(block.type))
}
