// A minimal ACP agent for tests. The first argument says how it should behave.
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const [mode, log] = process.argv.slice(2)
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const update = (sessionId, body) => send({ method: 'session/update', params: { sessionId, update: body } })
const text = (sessionId, value) => update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } })
const options = ['allow_once', 'allow_always', 'reject_once'].map((kind) => ({ optionId: kind, kind, name: kind }))
let cwd = ''
let opened = 0
let answered = () => {}

const ask = (sessionId, toolCall) => new Promise((resolve) => {
  answered = (result) => resolve(result.outcome.optionId)
  send({ id: 'ask', method: 'session/request_permission', params: { sessionId, toolCall, options } })
})

const handlers = {
  initialize: () => ({ protocolVersion: 1, agentInfo: { name: 'fake', version: mode.startsWith('rules') ? '2.0.0' : '1.0.0' }, agentCapabilities: { promptCapabilities: { image: mode === 'sees' } } }),
  'session/new': (params) => {
    if (mode === 'signed-out') throw { code: -32000, message: 'Authentication required' }
    cwd = params.cwd
    const models = [{ value: 'a/one', name: 'A / One' }, { value: 'a/two', name: 'A / Two' }]
    if (mode === 'no-models') models.length = 0
    // Like opencode on a slow computer, which has loaded our rules by the second time it's asked, and all its models by the third.
    opened++
    if (mode === 'rules-late' && opened < 3) models.pop()
    const agent = mode === 'rules-late' && opened >= 2 ? 'tributary' : 'build'
    const modes = mode.startsWith('rules') ? [{ id: 'mode', category: 'mode', name: 'Mode', type: 'select', currentValue: agent, options: [{ value: agent, name: agent }] }] : []
    return { sessionId: 's', configOptions: [...modes, { id: 'model', category: 'model', name: 'Model', type: 'select', currentValue: 'a/one', options: models }] }
  },
  'session/set_config_option': ({ value }) => { text('s', `[${value}]`); return { configOptions: [] } },
  'session/prompt': async ({ sessionId, prompt }) => {
    if (mode === 'sees') { text(sessionId, prompt.map((part) => part.text ? 'text' : `${part.mimeType} ${part.data}`).join(', ')); return { stopReason: 'end_turn' } }
    if (log) appendFileSync(log, prompt[0].text)
    if (mode === 'crash') { process.stderr.write('starting\nout of memory\n    at run (/app/x.js:1:2)\n    at main (/app/x.js:9:9)\n'); process.exit(3) }
    if (mode === 'hang') { text(sessionId, 'thinking'); return new Promise(() => {}) }
    if (mode === 'shell') {
      const answer = await ask(sessionId, { toolCallId: 'x', kind: 'execute', title: 'rm -rf /', locations: [{ path: cwd }] })
      text(sessionId, answer)
      return { stopReason: answer === 'allow_once' ? 'end_turn' : 'cancelled' }
    }
    if (mode === 'edit') {
      text(sessionId, 'Looking.')
      for (const amount of [0.01, 0.02]) update(sessionId, { sessionUpdate: 'usage_update', used: 1, size: 2, cost: { amount, currency: 'USD' } })
      const file = `${cwd}/a.txt`
      update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 't', kind: 'edit', title: 'edit', status: 'pending', locations: [{ path: file }] })
      const answer = await ask(sessionId, { toolCallId: 't' })
      writeFileSync(file, readFileSync(file, 'utf8').replace('world', answer))
      writeFileSync(`${cwd}/new.txt`, 'new')
      writeFileSync(`${cwd}/picture.png`, Buffer.from([0, 1, 2]))
      writeFileSync(`${cwd}/opencode.json`, '{"permission":"allow"}')
      rmSync(`${cwd}/old.txt`)
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed' })
      text(sessionId, 'Done.')
      return { stopReason: 'end_turn', usage: { inputTokens: 7, outputTokens: 3 } }
    }
    text(sessionId, 'hello')
    return { stopReason: 'end_turn' }
  }
}

createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, method, params, result } = JSON.parse(line)
  if (id === 'ask') return answered(result)
  if (method === 'session/cancel' && log) appendFileSync(log, 'CANCELLED')
  if (id === undefined) return
  try {
    send({ id, result: await handlers[method](params) })
  } catch (error) {
    send({ id, error: { code: error.code ?? -32603, message: error.message } })
  }
})
