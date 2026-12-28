import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProviderKind } from '@shared/types'
import { PlanSchema } from '../src/main/orchestrator/plan'
import { AnthropicProvider } from '../src/main/providers/anthropic'
import { OllamaProvider } from '../src/main/providers/ollama'
import { OpenAIProvider } from '../src/main/providers/openai'
import { OpenAICompatibleProvider } from '../src/main/providers/openaiCompatible'
import { createProvider } from '../src/main/providers'
import { impatient } from '../src/main/providers/patience'
import { ProviderError, type GenerateRequest, type Provider, type Tool, type Usage } from '../src/main/providers/types'
import { z } from 'zod'

/** These run the real SDKs over real HTTP, against a local stand-in for each provider. */
let close = (): void => {}
afterEach(() => close())

interface Seen { url: string; headers: IncomingMessage['headers']; body: any }

async function serve(handle: (seen: Seen, response: ServerResponse) => void): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = []
  const server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    const entry = { url: request.url!, headers: request.headers, body: raw ? JSON.parse(raw) : null }
    seen.push(entry)
    handle(entry, response)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  close = () => { server.closeAllConnections(); server.close() }
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen }
}
const json = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, { 'content-type': 'application/json', 'x-should-retry': 'false' }).end(JSON.stringify(body))
}
const sse = (response: ServerResponse, events: { event?: string; data: unknown }[]): void => {
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const { event, data } of events) {
    response.write(`${event ? `event: ${event}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`)
  }
  response.end()
}
const request = (extra: Partial<GenerateRequest> = {}): GenerateRequest => ({
  model: 'm', system: 'be nice', messages: [{ role: 'user', content: 'hi' }], maxOutput: null, signal: new AbortController().signal, ...extra
})

/** Runs a request to the end, and adds up what it reported using. */
async function complete(provider: Provider, extra: Partial<GenerateRequest> = {}) {
  const tokens = { input: 0, output: 0 }
  const result = await provider.generate(request({ ...extra, onUsage: ({ input, output }) => { tokens.input += input; tokens.output += output } }))
  return { ...result, tokens }
}

/** Records what it was asked for, so tests can check the round trip. */
function lookup(): { tool: Tool; asked: string[] } {
  const asked: string[] = []
  const tool: Tool = {
    name: 'look_up', description: 'Looks something up', input: z.object({ word: z.string() }),
    run: async ({ word }: { word: string }) => { asked.push(word); return `meaning of ${word}` }
  }
  return { tool, asked }
}

describe('OpenAI-compatible', () => {
  const chunk = (delta: object, finish_reason: string | null = null) => ({
    data: { id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason }] }
  })
  const usage = { data: { id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } } }
  const make = (url: string, kind: 'custom' | 'google' | 'openrouter' = 'custom') => new OpenAICompatibleProvider(kind, 'Test', `${url}/v1`, 'key')

  it('streams text and counts tokens', async () => {
    const { url, seen } = await serve((_, r) => sse(r, [chunk({ content: 'Hel' }), chunk({ content: 'lo' }), chunk({}, 'stop'), usage, { data: '[DONE]' }]))
    const pieces: string[] = []
    const result = await complete(make(url), { onText: (t) => pieces.push(t) })
    expect(result).toEqual({ text: 'Hello', tokens: { input: 3, output: 4 }, truncated: false })
    expect(pieces).toEqual(['Hel', 'lo'])
    expect(seen[0]!.headers.authorization).toBe('Bearer key')
    expect(seen[0]!.body.messages[0]).toEqual({ role: 'system', content: 'be nice' })
  })

  it('runs tools, returning every field the server sent', async () => {
    const { tool, asked } = lookup()
    const call = (extra: object, args: string) => chunk({ tool_calls: [{ index: 0, function: { arguments: args }, ...extra }] })
    const { url, seen } = await serve((s, r) => sse(r, s.body.messages.length > 2 ? [chunk({ content: 'Done.' }, 'stop'), usage] : [
      chunk({ content: 'Checking.', reasoning_content: 'hmm' }),
      // Two parallel calls that share an index, one arriving in pieces, as Gemini and others do.
      call({ id: 'c1', type: 'function', function: { name: 'look_up', arguments: '{"wo' }, extra_content: { google: { thought_signature: 'sig' } } }, ''),
      call({}, 'rd":"a"}'), call({ id: 'c2', function: { name: 'look_up', arguments: '{"word":"b"}' } }, ''), chunk({}, 'stop'), usage
    ]))
    const result = await complete(make(url), { tools: [tool] })
    expect(asked).toEqual(['a', 'b'])
    expect(result).toEqual({ text: 'Checking.\n\nDone.', tokens: { input: 6, output: 8 }, truncated: false })
    const [assistant, ...results] = seen[1]!.body.messages.slice(2)
    expect(assistant).toMatchObject({ role: 'assistant', content: 'Checking.', reasoning_content: 'hmm' })
    expect(assistant.tool_calls[0]).toEqual({ id: 'c1', type: 'function', function: { name: 'look_up', arguments: '{"word":"a"}' }, extra_content: { google: { thought_signature: 'sig' } } })
    expect(results).toEqual([{ role: 'tool', tool_call_id: 'c1', content: 'meaning of a' }, { role: 'tool', tool_call_id: 'c2', content: 'meaning of b' }])
  })

  it('never runs a tool call that was cut off, and reports bad input to the model', async () => {
    const { tool, asked } = lookup()
    let finish = 'length'
    const { url, seen } = await serve((s, r) => sse(r, s.body.messages.length > 2 ? [chunk({ content: 'ok' }, 'stop')] : [
      chunk({ tool_calls: [{ index: 0, id: 'c', function: { name: 'look_up', arguments: '{"word":' } }] }), chunk({}, finish)]))
    await expect(make(url).generate(request({ tools: [tool] }))).rejects.toThrow(/cut off/)
    finish = 'tool_calls'
    await make(url).generate(request({ tools: [tool] }))
    expect(seen.at(-1)!.body.messages.at(-1).content).toContain("isn't valid")
    expect(asked).toEqual([])
  })

  it('stops offering tools to a model that never finishes', async () => {
    const { tool, asked } = lookup()
    const { url } = await serve((s, r) => sse(r, s.body.tool_choice === 'none' ? [chunk({ content: 'fine' }, 'stop')] : [
      chunk({ tool_calls: [{ index: 0, id: 'c', function: { name: 'look_up', arguments: '{"word":"x"}' } }] }, 'tool_calls')]))
    expect((await make(url).generate(request({ tools: [tool] }))).text).toBe('fine')
    expect(asked).toHaveLength(40)
  })

  it('never forwards OPENAI_* settings from the environment', async () => {
    process.env['OPENAI_ORG_ID'] = 'org-private'
    process.env['OPENAI_PROJECT_ID'] = 'proj-private'
    const { url, seen } = await serve((_, r) => sse(r, [chunk({ content: 'x' }, 'stop')]))
    await make(url).generate(request())
    delete process.env['OPENAI_ORG_ID']
    delete process.env['OPENAI_PROJECT_ID']
    expect(JSON.stringify(seen[0]!.headers)).not.toContain('private')
  })

  it('retries without a schema when the server rejects one', async () => {
    const { url, seen } = await serve((s, r) =>
      s.body.response_format ? json(r, 400, { error: { message: 'response_format unsupported' } }) : sse(r, [chunk({ content: '{}' }, 'stop')]))
    await make(url).generate(request({ schema: { name: 'plan', shape: PlanSchema } }))
    expect(seen.map((s) => s.body.response_format?.type)).toEqual(['json_schema', undefined])
  })

  it('lists chat models only, with clean ids', async () => {
    const { url } = await serve((_, r) => json(r, 200, { object: 'list', data: [{ id: 'models/gemini-x' }, { id: 'text-embedding-3' }, { id: 'a/b', name: 'Nice Name' }] }))
    expect((await make(url).listModels()).map((m) => [m.id, m.name])).toEqual([['gemini-x', 'gemini-x'], ['a/b', 'Nice Name']])
  })

  it('checks OpenRouter keys, since its model list is public', async () => {
    const { url } = await serve((s, r) => (s.url.endsWith('/key') ? json(r, 401, { error: { message: 'no' } }) : json(r, 200, { data: [] })))
    await expect(make(url, 'openrouter').listModels()).rejects.toMatchObject({ kind: 'auth' })
  })

  it.each([
    [401, 'auth'], [402, 'billing'], [404, 'missing'], [429, 'rate'], [500, 'offline'], [400, 'other']
  ])('explains a %i as "%s"', async (status, kind) => {
    const { url } = await serve((_, r) => json(r, status, { error: { message: 'bad' } }))
    await expect(make(url).generate(request())).rejects.toMatchObject({ name: 'ProviderError', kind })
  })

  it('doesn’t blame a key that was never there', async () => {
    const { url } = await serve((_, r) => json(r, 401, { error: { message: 'no' } }))
    await expect(new OpenAICompatibleProvider('custom', 'Test', `${url}/v1`, '').generate(request()))
      .rejects.toMatchObject({ kind: 'auth', message: expect.stringContaining('none is saved') })
    await expect(make(url).generate(request())).rejects.toMatchObject({ message: "Test didn't accept the API key." })
  })

  it('recognises Gemini’s way of rejecting a key, in both shapes it uses', async () => {
    const error = { error: { code: 400, message: 'Please pass a valid API key', status: 'INVALID_ARGUMENT' } }
    for (const body of [error, [error]]) {
      const { url } = await serve((_, r) => json(r, 400, body))
      await expect(make(url, 'google').generate(request())).rejects.toMatchObject({ kind: 'auth' })
      close()
    }
  })

  it('reports an unreachable server', async () => {
    await expect(new OpenAICompatibleProvider('custom', 'Test', 'http://127.0.0.1:1/v1', '').listModels()).rejects.toMatchObject({ kind: 'offline' })
  })

  it('does not pass off a dropped connection as a finished answer', async () => {
    const { url } = await serve((_, r) => sse(r, [chunk({ content: 'half an ans' })]))
    await expect(make(url).generate(request())).rejects.toMatchObject({ kind: 'offline' })
  })

  it('stops when told to', async () => {
    const abort = new AbortController()
    const { url } = await serve((_, r) => {
      r.writeHead(200, { 'content-type': 'text/event-stream' })
      r.write(`data: ${JSON.stringify(chunk({ content: 'x' }).data)}\n\n`)
    })
    await expect(make(url).generate(request({ signal: abort.signal, onText: () => abort.abort() }))).rejects.toThrow()
  })
})

describe('OpenAI', () => {
  const make = (url: string) => new OpenAIProvider('OpenAI', `${url}/v1`, 'key')
  const done = (output: object[], extra: object = {}, type = 'response.completed') => ({
    event: type, data: { type, sequence_number: 9, response: { id: 'r', object: 'response', status: 'completed', output, usage: { input_tokens: 3, output_tokens: 4 }, incomplete_details: null, ...extra } }
  })
  const delta = (text: string) => ({ event: 'response.output_text.delta', data: { type: 'response.output_text.delta', delta: text, item_id: 'm', output_index: 0, content_index: 0, sequence_number: 1, logprobs: [] } })
  const message = (part: object) => ({ type: 'message', id: 'm', role: 'assistant', status: 'completed', content: [part] })
  const said = (text: string) => message({ type: 'output_text', text, annotations: [] })

  it('runs tools through the Responses API without storing anything', async () => {
    const { tool, asked } = lookup()
    const { url, seen } = await serve((s, r) => sse(r, s.body.input.length > 1 ? [delta('Done.'), done([said('Done.')])] : [
      done([{ type: 'reasoning', id: 'rs', summary: [], encrypted_content: 'sealed' }, { type: 'function_call', id: 'fc', call_id: 'c1', name: 'look_up', arguments: '{"word":"a"}', status: 'completed' }])]))
    const result = await complete(make(url), { tools: [tool] })
    expect(result).toEqual({ text: 'Done.', tokens: { input: 6, output: 8 }, truncated: false })
    expect(asked).toEqual(['a'])
    expect(seen[0]!.url).toBe('/v1/responses')
    expect(seen[0]!.body).toMatchObject({ store: false, instructions: 'be nice', tools: [{ type: 'function', name: 'look_up', strict: true, parameters: { additionalProperties: false, required: ['word'] } }] })
    expect(seen[1]!.body.input).toMatchObject([
      { role: 'user' }, { type: 'reasoning', encrypted_content: 'sealed' }, { type: 'function_call', call_id: 'c1' },
      { type: 'function_call_output', call_id: 'c1', output: 'meaning of a' }
    ])
  })

  it('asks for JSON, and reports refusals, cut-offs, failures and dropped connections', async () => {
    const ask = request({ schema: { name: 'plan', shape: PlanSchema } })
    const outcomes: [object[], object][] = [
      [[done([message({ type: 'refusal', refusal: 'no' })])], { kind: 'refused' }],
      [[done([], { status: 'incomplete', incomplete_details: { reason: 'content_filter' } }, 'response.incomplete')], { kind: 'refused' }],
      [[done([], { status: 'failed', error: { code: 'rate_limit_exceeded', message: 'slow down' } }, 'response.failed')], { kind: 'rate' }],
      [[delta('half')], { kind: 'offline' }]
    ]
    for (const [events, expected] of outcomes) {
      const { url, seen } = await serve((_, r) => sse(r, events as { data: unknown }[]))
      await expect(make(url).generate(ask)).rejects.toMatchObject(expected)
      expect(seen[0]!.body.text.format).toMatchObject({ type: 'json_schema', name: 'plan', strict: true })
      close()
    }
    const { url } = await serve((_, r) => sse(r, [delta('half'), done([said('half')], { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }, 'response.incomplete')]))
    expect(await make(url).generate(request())).toMatchObject({ text: 'half', truncated: true })
  })
})

describe('Ollama', () => {
  const make = (url: string) => new OllamaProvider('Ollama', `${url}/v1`)
  const ndjson = (response: ServerResponse, chunks: object[]) => {
    // Split mid-line, to check that pieces are joined up properly.
    const text = chunks.map((c) => JSON.stringify(c)).join('\n')
    response.writeHead(200).write(text.slice(0, 25))
    setTimeout(() => response.end(text.slice(25)), 5)
  }
  const end = { message: { content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 3, eval_count: 4 }

  it('runs tools, with room to think and no silent cutting', async () => {
    const { tool, asked } = lookup()
    const { url, seen } = await serve((s, r) => ndjson(r, s.body.messages.length > 2 ? [{ message: { content: 'Dø' } }, { message: { content: 'ne.' } }, end] : [
      { message: { content: '', thinking: 'hm' } }, { message: { content: '', tool_calls: [{ id: 'x', function: { index: 0, name: 'look_up', arguments: { word: 'a' } } }] } }, end]))
    expect(await complete(make(url), { tools: [tool] })).toEqual({ text: 'Døne.', tokens: { input: 6, output: 8 }, truncated: false })
    expect(asked).toEqual(['a'])
    expect(seen[0]).toMatchObject({ url: '/api/chat', body: { truncate: false, options: { num_ctx: 16384 } } })
    expect(seen[1]!.body.messages.slice(2)).toMatchObject([{ role: 'assistant', thinking: 'hm', tool_calls: [{ id: 'x' }] }, { role: 'tool', tool_name: 'look_up', content: 'meaning of a' }])
  })
  it('skips thinking for simple forms, but not when care is needed', async () => {
    const { url, seen } = await serve((_, r) => ndjson(r, [{ message: { content: '{}' } }, end]))
    const schema = { name: 'plan', shape: z.object({ a: z.string() }) }
    await make(url).generate(request({ schema }))
    await make(url).generate(request({ schema, careful: true }))
    expect(seen.map((s) => [s.body.format.type, s.body.think])).toEqual([['object', false], ['object', undefined]])
  })
  it('explains what went wrong', async () => {
    const problems: [number, string, RegExp][] = [
      [400, 'request (12035 tokens) exceeds the available context size (4096 tokens)', /too long/],
      [400, 'registry/x does not support tools', /can’t work with files/], [404, "model 'x' not found", /couldn't find/]
    ]
    for (const [status, error, expected] of problems) {
      const { url } = await serve((_, r) => json(r, status, { error }))
      await expect(make(url).generate(request())).rejects.toThrow(expected)
      close()
    }
    const { url } = await serve((_, r) => ndjson(r, [{ message: { content: 'half an answer' } }]))
    await expect(make(url).generate(request())).rejects.toMatchObject({ kind: 'offline' })
  })
})

describe('Anthropic', () => {
  const reply = (text: string, stop_reason: string, extra: object[] = []) => [
    { event: 'message_start', data: { type: 'message_start', message: { id: 'msg', type: 'message', role: 'assistant', model: 'served', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 2 } } } },
    ...extra.map((data) => ({ event: (data as { type: string }).type, data })),
    { event: 'content_block_start', data: { type: 'content_block_start', index: extra.length / 2, content_block: { type: 'text', text: '' } } },
    { event: 'content_block_delta', data: { type: 'content_block_delta', index: extra.length / 2, delta: { type: 'text_delta', text } } },
    { event: 'content_block_stop', data: { type: 'content_block_stop', index: extra.length / 2 } },
    { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 9 } } },
    { event: 'message_stop', data: { type: 'message_stop' } }
  ]
  const make = (url: string) => new AnthropicProvider('Anthropic', url, 'key')

  it('streams text and counts tokens, including cached ones', async () => {
    const { url, seen } = await serve((_, r) => sse(r, reply('Hello', 'end_turn')))
    const result = await complete(make(url), { model: 'claude-haiku-5-5', maxOutput: 200_000 })
    expect(result).toEqual({ text: 'Hello', tokens: { input: 7, output: 9 }, truncated: false })
    expect(seen[0]!.headers.authorization).toBe('Bearer key')
    expect(seen[0]!.body).toMatchObject({ max_tokens: 64_000, system: 'be nice', stream: true })
    expect(seen[0]!.body).not.toHaveProperty('fallbacks')
  })

  it('runs tools, and leaves out a declined model’s work when sending the reply back', async () => {
    const { tool, asked } = lookup()
    const block = (index: number, content_block: object, json?: string) => [
      { event: 'content_block_start', data: { type: 'content_block_start', index, content_block } },
      ...(json ? [{ event: 'content_block_delta', data: { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json } } }] : []),
      { event: 'content_block_stop', data: { type: 'content_block_stop', index } }
    ]
    const whole = reply('', 'tool_use')
    const { url, seen } = await serve((s, r) => sse(r, s.body.messages.length > 1 ? reply('Done.', 'end_turn') : [
      whole[0]!, ...block(0, { type: 'thinking', thinking: 'old', signature: 's0' }), ...block(1, { type: 'tool_use', id: 't0', name: 'look_up', input: {} }, '{"word":"declined"}'),
      ...block(2, { type: 'fallback', from: { model: 'claude-opus-5-6' }, to: { model: 'served' } }),
      ...block(3, { type: 'thinking', thinking: 'new', signature: 's1' }), ...block(4, { type: 'tool_use', id: 't1', name: 'look_up', input: {} }, '{"word":"a"}'), ...whole.slice(-2)
    ]))
    const result = await complete(make(url), { model: 'claude-opus-5-6', tools: [tool] })
    expect(asked).toEqual(['a'])
    expect(result).toMatchObject({ text: 'Done.', servedBy: 'served', tokens: { input: 14, output: 18 } })
    expect(seen[0]!.body).toMatchObject({ tool_choice: { type: 'auto' }, cache_control: { type: 'ephemeral' }, tools: [{ name: 'look_up', input_schema: { type: 'object', required: ['word'] } }] })
    const [, assistant, results] = seen[1]!.body.messages
    expect(assistant.content.map((b: { type: string; signature?: string }) => b.signature ?? b.type)).toEqual(['fallback', 's1', 'tool_use'])
    expect(results.content).toEqual([{ type: 'tool_result', tool_use_id: 't1', content: 'meaning of a', is_error: false }])
  })

  it('uses the key it was given, not credentials from the environment', async () => {
    process.env['ANTHROPIC_AUTH_TOKEN'] = 'someone-elses'
    const { url, seen } = await serve((_, r) => sse(r, reply('Hello', 'end_turn')))
    await make(url).generate(request())
    delete process.env['ANTHROPIC_AUTH_TOKEN']
    expect(seen[0]!.headers.authorization).toBe('Bearer key')
  })

  it('asks for a fallback on models that support one, and says who answered', async () => {
    const { url, seen } = await serve((_, r) => sse(r, reply('ok', 'end_turn', [
      { type: 'content_block_start', index: 0, content_block: { type: 'fallback', from: { model: 'claude-opus-5-6' }, to: { model: 'served' } } },
      { type: 'content_block_stop', index: 0 }
    ])))
    const result = await complete(make(url), { model: 'claude-opus-5-6' })
    expect(seen[0]!.body.fallbacks).toBe('default')
    expect(seen[0]!.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01')
    expect(result.servedBy).toBe('served')
  })

  it('sends a schema, and reports refusals, format failures and cut-offs', async () => {
    let stop = 'refusal'
    const { url, seen } = await serve((_, r) => sse(r, reply('{"tasks":', stop)))
    const ask = request({ schema: { name: 'plan', shape: PlanSchema } })
    await expect(make(url).generate(ask)).rejects.toMatchObject({ kind: 'refused', canHandOff: false })
    expect(seen[0]!.body.output_config.format.type).toBe('json_schema')
    stop = 'schema_enforcement_failed'
    await expect(make(url).generate(ask)).rejects.toMatchObject({ kind: 'other' })
    stop = 'max_tokens'
    expect(await make(url).generate(ask)).toMatchObject({ truncated: true })
  })

  it('explains a bad key', async () => {
    const { url } = await serve((_, r) => json(r, 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }))
    await expect(make(url).listModels()).rejects.toMatchObject({ kind: 'auth', message: "Anthropic didn't accept the API key." })
  })
})

describe('a service that goes quiet', () => {
  const ask = (url: string, extra: Partial<GenerateRequest> = {}) =>
    impatient(new OpenAICompatibleProvider('google', 'Google', `${url}/v1`, 'key'), 'Google').generate(request({ patience: 150, ...extra }))
  const piece = (content: string, finish: string | null = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: finish }] })}\n\n`

  it('is given up on, whether it never starts or stops partway', async () => {
    for (const start of [false, true]) {
      const { url } = await serve((_, r) => { if (start) r.writeHead(200, { 'content-type': 'text/event-stream' }).write(piece('Hel')) })
      await expect(ask(url)).rejects.toMatchObject({ kind: 'offline', message: 'Google took too long to respond.' })
    }
  })
  it('has as long as it likes while something keeps arriving', async () => {
    const { url } = await serve((_, r) => {
      r.writeHead(200, { 'content-type': 'text/event-stream' })
      let sent = 0
      const timer = setInterval(() => {
        r.write(piece('a', ++sent === 8 ? 'stop' : null))
        if (sent === 8) { clearInterval(timer); r.end('data: [DONE]\n\n') }
      }, 50)
    })
    expect((await ask(url)).text).toBe('aaaaaaaa')
  })
  it('is stopped by the user as usual', async () => {
    const { url } = await serve(() => {})
    const abort = new AbortController()
    setTimeout(() => abort.abort(), 30)
    await expect(ask(url, { signal: abort.signal })).rejects.not.toBeInstanceOf(ProviderError)
  })
  it('isn’t rushed if it runs on the user’s own computer or network', async () => {
    const isRushed = (kind: ProviderKind, baseURL: string) => createProvider({ id: 'x', kind, label: 'X', baseURL }, 'k', '').constructor === Object
    expect([isRushed('ollama', 'http://localhost:11434/v1'), isRushed('custom', 'http://192.168.1.5/v1'), isRushed('custom', 'https://ai.example.com/v1'), isRushed('google', 'https://g.example/v1')])
      .toEqual([false, false, true, true])
  })
})

describe('images', () => {
  const picture = { name: 'cat.png', type: 'image/png' as const, data: 'QUJD' }
  const messages = [{ role: 'user' as const, content: 'what is it?', images: [picture] }]
  /** What the provider was sent. The empty reply makes it fail afterwards, which doesn't matter here. */
  const sent = async (make: (url: string) => { generate(r: GenerateRequest): Promise<unknown> }): Promise<any> => {
    const { url, seen } = await serve((_, r) => sse(r, []))
    await make(url).generate(request({ messages })).catch(() => {})
    close()
    return seen[0]!.body
  }

  it('go to each provider in its own format, before the text', async () => {
    expect((await sent((url) => new AnthropicProvider('A', url, 'k'))).messages).toEqual([{
      role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }, { type: 'text', text: 'what is it?' }]
    }])
    expect((await sent((url) => new OpenAIProvider('O', `${url}/v1`, 'k'))).input).toEqual([{
      role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,QUJD', detail: 'auto' }, { type: 'input_text', text: 'what is it?' }]
    }])
    expect((await sent((url) => new OpenAICompatibleProvider('google', 'G', `${url}/v1`, 'k'))).messages[1]).toEqual({
      role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }, { type: 'text', text: 'what is it?' }]
    })
    expect((await sent((url) => new OllamaProvider('L', url))).messages[1]).toEqual({ role: 'user', content: 'what is it?', images: ['QUJD'] })
  })
  it('are known to work or not, where the provider says', async () => {
    const { url } = await serve((_, r) => json(r, 200, {
      data: [{ id: 'sees', architecture: { input_modalities: ['text', 'image'] } }, { id: 'blind', architecture: { input_modalities: ['text'] } }, { id: 'unsaid' }],
      models: [{ name: 'sees', capabilities: ['completion', 'vision'] }, { name: 'blind', capabilities: ['completion'] }, { name: 'unsaid' }]
    }))
    for (const provider of [new OpenAICompatibleProvider('openrouter', 'R', `${url}/v1`, 'k'), new OllamaProvider('L', url)]) {
      expect((await provider.listModels()).map((m) => m.images)).toEqual([true, false, undefined])
    }
  })
})

describe('what a request used', () => {
  const used = async (provider: Provider): Promise<Usage[]> => {
    const all: Usage[] = []
    await provider.generate(request({ onUsage: (usage) => all.push(usage) })).catch(() => {})
    return all
  }
  const chat = (usage: object) => ({ data: { id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta: { content: 'a' }, finish_reason: 'stop' }], usage } })

  it('counts Gemini’s thinking, and keeps cached input apart', async () => {
    const { url } = await serve((_, r) => sse(r, [chat({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 115, prompt_tokens_details: { cached_tokens: 4 } })]))
    expect(await used(new OpenAICompatibleProvider('google', 'G', `${url}/v1`, 'k'))).toMatchObject([{ input: 10, output: 105, cacheRead: 4 }])
  })
  it('counts a running total once, and takes OpenRouter’s word for the cost', async () => {
    const { url } = await serve((_, r) => sse(r, [chat({ prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 }), chat({ prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0.25 })]))
    expect(await used(new OpenAICompatibleProvider('openrouter', 'R', `${url}/v1`, 'k'))).toMatchObject([{ input: 10, output: 2, cost: 0.25 }])
  })
})
