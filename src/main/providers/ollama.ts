import { z } from 'zod'
import type { ModelOption } from '@shared/types'
import { NOT_CHAT } from './openaiCompatible'
import { jsonSchema, MAX_STEPS, Reply, runTool } from './steps'
import { errorFromStatus, ProviderError, type GenerateRequest, type GenerateResult, type Provider } from './types'

/**
 * How much a local model can keep in mind, in tokens. Ollama's own default is 4,096 on most
 * computers, which a single source file can fill. Larger values need more memory.
 */
const CONTEXT = 16_384

const ChunkSchema = z.object({
  error: z.string().optional(),
  message: z.object({
    content: z.string().default(''),
    thinking: z.string().optional(),
    tool_calls: z.array(z.looseObject({ function: z.looseObject({ name: z.string(), arguments: z.unknown() }) })).optional()
  }).optional(),
  done: z.boolean().default(false),
  done_reason: z.string().optional(),
  prompt_eval_count: z.number().optional(),
  eval_count: z.number().optional()
})
type Chunk = z.infer<typeof ChunkSchema>
type ToolCall = NonNullable<NonNullable<Chunk['message']>['tool_calls']>[number]

/**
 * Uses Ollama's own API. Its OpenAI-style one can't set the context size, and quietly drops the
 * start of anything too long, which leads to confident wrong answers.
 */
export class OllamaProvider implements Provider {
  private readonly root: string

  constructor(private readonly label: string, baseURL: string) {
    this.root = baseURL.replace(/\/(v1\/?)?$/, '')
  }

  async listModels(): Promise<ModelOption[]> {
    const response = await this.fetch('/api/tags')
    const { models } = z.object({ models: z.array(z.object({ name: z.string(), capabilities: z.array(z.string()).optional() })) }).parse(await response.json())
    return models.filter(({ name }) => !NOT_CHAT.test(name)).map(({ name, capabilities }) => ({
      id: name, name, maxOutput: null, ...(capabilities && { images: capabilities.includes('vision') })
    }))
  }

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    const { tools, signal, model } = request
    const messages: object[] = [{ role: 'system', content: request.system }, ...request.messages.map(({ role, content, images }) => ({
      role, content, ...(images?.length && { images: images.map(({ data }) => data) })
    }))]
    const reply = new Reply(request.onText)
    const tokens = { input: 0, output: 0 }

    for (let step = 1; ; step++) {
      const response = await this.fetch('/api/chat', {
        method: 'POST',
        signal,
        body: JSON.stringify({
          model, messages,
          stream: true,
          truncate: false, // Fail clearly instead of dropping part of the conversation.
          options: { num_ctx: CONTEXT },
          ...(request.schema && { format: z.toJSONSchema(request.schema.shape) }),
          // Filling in a form rarely needs long reasoning, and small computers are slow at it.
          ...(request.schema && !request.careful && { think: false }),
          ...(tools && step <= MAX_STEPS && {
            tools: tools.map((tool) => ({
              type: 'function', function: { name: tool.name, description: tool.description, parameters: jsonSchema(tool) }
            }))
          })
        })
      })
      reply.nextStep()
      let content = ''
      let thinking = ''
      let last: Chunk | undefined
      const calls: ToolCall[] = []
      for await (const line of lines(response, this.label)) {
        const chunk = ChunkSchema.parse(JSON.parse(line))
        if (chunk.error) throw new ProviderError('other', `${this.label} returned an error: ${chunk.error}`)
        if (chunk.message?.content) {
          content += chunk.message.content
          reply.add(chunk.message.content)
        }
        thinking += chunk.message?.thinking ?? ''
        calls.push(...(chunk.message?.tool_calls ?? []))
        if (chunk.done) last = chunk
      }
      if (!last) throw new ProviderError('offline', `${this.label} stopped responding partway through.`)
      tokens.input += last.prompt_eval_count ?? 0
      tokens.output += last.eval_count ?? 0

      const truncated = last.done_reason === 'length'
      if (calls.length === 0 || !tools) return { text: reply.text, tokens, truncated }
      if (truncated) throw new ProviderError('other', `${model} was cut off partway through a change.`)

      messages.push({ role: 'assistant', content, tool_calls: calls, ...(thinking && { thinking }) })
      for (const call of calls) {
        const { text } = await runTool(tools, call.function.name, call.function.arguments)
        messages.push({ role: 'tool', tool_name: call.function.name, content: text })
      }
      signal.throwIfAborted()
    }
  }

  private async fetch(path: string, options: RequestInit = {}): Promise<Response> {
    let response: Response
    try {
      response = await fetch(`${this.root}${path}`, options)
    } catch (error) {
      if (options.signal?.aborted) throw error
      throw errorFromStatus(this.label, undefined, '')
    }
    if (response.ok) return response
    const detail = await response.text()
    if (/exceeds the available context/i.test(detail)) {
      throw new ProviderError('other', 'This is too long for a model running on this computer. Try a shorter conversation or fewer files.')
    }
    if (/does not support tools/i.test(detail)) {
      throw new ProviderError('other', 'This model can’t work with files. Choose one that Ollama lists as supporting tools.')
    }
    throw errorFromStatus(this.label, response.status, detail)
  }
}

/** Splits a streamed response into lines, each of which is one JSON message. */
async function* lines(response: Response, label: string): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for await (const piece of response.body!) {
      buffer += decoder.decode(piece as Uint8Array, { stream: true })
      const complete = buffer.split('\n')
      buffer = complete.pop()!
      for (const line of complete) if (line.trim()) yield line
    }
  } catch (error) {
    if (error instanceof Error && (error.name === 'AbortError' || !(error instanceof TypeError))) throw error
    throw new ProviderError('offline', `${label} stopped responding partway through.`)
  }
  if (buffer.trim()) yield buffer
}
