import type OpenAI from 'openai'
import { zodTextFormat } from 'openai/helpers/zod'
import { toResponseInputItems } from 'openai/lib/responses/ResponseInputItems'
import { OpenAICompatibleProvider } from './openaiCompatible'
import { jsonSchema, MAX_STEPS, parseArguments, Reply, runTool } from './steps'
import { dataURL, errorFromStatus, ProviderError, type GenerateRequest, type GenerateResult } from './types'

/** OpenAI itself. Its newest models can only use tools through the Responses API. */
export class OpenAIProvider extends OpenAICompatibleProvider {
  constructor(label: string, baseURL: string, apiKey: string) {
    super('openai', label, baseURL, apiKey)
  }

  protected override async converse(request: GenerateRequest, useSchema: boolean): Promise<GenerateResult> {
    const { tools, signal } = request
    const input: OpenAI.Responses.ResponseInput = request.messages.map(({ role, content, images = [] }) => ({
      role,
      content: images.length === 0 ? content : [
        ...images.map((image) => ({ type: 'input_image' as const, image_url: dataURL(image), detail: 'auto' as const })),
        { type: 'input_text' as const, text: content }
      ]
    }))
    const reply = new Reply(request.onText)

    for (let step = 1; ; step++) {
      request.onStep?.()
      const stream = await this.client.responses.create(
        {
          model: request.model,
          instructions: request.system,
          input,
          stream: true,
          store: false, // Don't keep the user's conversations on OpenAI's servers.
          ...(useSchema && request.schema && { text: { format: zodTextFormat(request.schema.shape, request.schema.name) } }),
          ...(tools && {
            tools: tools.map((tool) => ({
              type: 'function' as const, name: tool.name, description: tool.description, parameters: jsonSchema(tool), strict: true
            })),
            tool_choice: step > MAX_STEPS ? ('none' as const) : ('auto' as const)
          })
        },
        { signal }
      )
      reply.nextStep()
      let response: OpenAI.Responses.Response | undefined
      for await (const event of stream) {
        request.onSign?.()
        if (event.type === 'response.output_text.delta') reply.add(event.delta)
        else if (event.type === 'response.completed' || event.type === 'response.incomplete') response = event.response
        else if (event.type === 'response.failed') throw this.failure(event.response.error?.code, event.response.error?.message)
        else if (event.type === 'error') throw this.failure(event.code, event.message)
      }
      signal.throwIfAborted()
      if (!response) throw new ProviderError('offline', `${this.label} stopped responding partway through.`)
      const { usage } = response
      if (usage) {
        const details = usage.input_tokens_details
        request.onUsage?.({ input: usage.input_tokens, output: usage.output_tokens, cacheRead: details?.cached_tokens, cacheWrite: details?.cache_write_tokens })
      }

      const cutOff = response.status === 'incomplete' ? (response.incomplete_details?.reason ?? 'unknown') : null
      const refused = response.output.some((item) => item.type === 'message' && item.content.some((part) => part.type === 'refusal'))
      if (refused || cutOff === 'content_filter') throw this.failure('content_filter')

      const calls = response.output.filter((item) => item.type === 'function_call')
      if (calls.length === 0 || !tools) return { text: reply.text, truncated: cutOff !== null }
      if (cutOff) throw new ProviderError('other', `${this.label} was cut off partway through a change.`)

      // Everything goes back in order, including reasoning, which the model needs to carry on.
      input.push(...toResponseInputItems(response.output))
      for (const call of calls) {
        const { text } = await runTool(tools, call.name, parseArguments(call.arguments))
        input.push({ type: 'function_call_output', call_id: call.call_id, output: text })
      }
    }
  }

  private failure(code: string | null | undefined, detail = 'unknown problem'): ProviderError {
    if (code === 'content_filter' || code?.includes('policy')) {
      return new ProviderError('refused', `${this.label} declined this request for safety reasons.`)
    }
    if (code === 'rate_limit_exceeded') return errorFromStatus(this.label, 429, detail)
    if (code === 'server_error') return errorFromStatus(this.label, 500, detail)
    return new ProviderError('other', `${this.label} returned an error: ${detail}`)
  }
}
