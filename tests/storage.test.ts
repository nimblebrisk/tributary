import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RunMessage } from '@shared/ipc'
import { applyEvent, newTurn } from '@shared/run'
import { DEFAULT_SETTINGS, type Connection } from '@shared/types'
import { staysLocal, suggestStrengths } from '../src/shared/providers'
import { DemoProvider } from '../src/main/providers/demo'
import { Runs } from '../src/main/runs'
import { Store } from '../src/main/store'
import { checkServerURL, withModels, withoutConnection } from '../src/main/team'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'tributary-')) })
afterEach(() => rm(root, { recursive: true }))

const demo: Connection = { id: 'demo', kind: 'demo', label: 'Demo', baseURL: '' }
const models = ['one', 'two', 'three'].map((id) => ({ id, name: id, maxOutput: null }))

describe('team', () => {
  it('keeps ratings when models are added or removed', () => {
    let settings = withModels({ ...DEFAULT_SETTINGS, connections: [demo] }, demo, models.slice(0, 2))
    settings.members[0]!.strengths.coding = 1
    settings = withModels({ ...settings, leadId: 'demo/two' }, demo, [models[0]!, models[2]!])
    expect(settings.members.map((m) => [m.model, m.strengths.coding])).toEqual([['one', 1], ['three', 4]])
    expect(settings.leadId).toBeNull()
    expect(new Set(settings.members.map((m) => m.color)).size).toBe(2)
    expect(withoutConnection(settings, 'demo')).toMatchObject({ connections: [], members: [] })
  })
  it('starts tiny models too low to check anyone’s work, without mistaking others for them', () => {
    const coding = (model: string): number => suggestStrengths(model).coding
    for (const tiny of ['qwen3:1.7b', 'qwen3:0.6b', 'llama3.2:3b', 'gemma3n:e4b', 'qwen2.5-coder:1.5b', 'ollama/qwen3:1.7b']) expect(coding(tiny), tiny).toBe(2)
    for (const small of ['qwen3:8b', 'claude-haiku-5-5', 'gemini-3-flash', 'gpt-5-mini']) expect(coding(small), small).toBe(3)
    for (const large of ['gemini-3-pro', 'gemma3:27b', 'qwen3:30b-a3b', 'gpt-oss:120b', 'claude-opus-5-6']) expect(coding(large), large).toBe(4)
    const agent: Connection = { id: 'a', kind: 'opencode', label: 'opencode', baseURL: '' }
    const { members } = withModels({ ...DEFAULT_SETTINGS, connections: [agent] }, agent, [{ id: 'ollama/qwen3:1.7b', name: 'x', maxOutput: null }, { id: 'opencode/deepseek-v4.1-flash-free', name: 'y', maxOutput: null }])
    expect(members.map((m) => m.strengths.coding)).toEqual([2, 5])
  })
  it('refuses to send a key unencrypted across the internet', () => {
    expect(() => checkServerURL('http://example.com/v1', true)).toThrow(/https/)
    for (const local of ['http://localhost:1234/v1', 'http://192.168.1.5/v1', 'http://[::1]:8080/v1', 'http://nas.local/v1']) {
      expect(checkServerURL(local, true)).toBe(local)
    }
    expect(checkServerURL('http://example.com/v1', false)).toBe('http://example.com/v1')
    expect(() => checkServerURL('file:///etc/passwd', false)).toThrow()
    expect(() => checkServerURL('nope', false)).toThrow(/full server address/)
  })
})

describe('store', () => {
  it('sets an unreadable settings file aside instead of losing it', async () => {
    await writeFile(join(root, 'settings.json'), '{"version":')
    const store = new Store(root)
    await store.load()
    expect(store.settings).toEqual(DEFAULT_SETTINGS)
    expect(await readFile(join(root, 'settings.json.unreadable'), 'utf8')).toBe('{"version":')
  })
  it('keeps the last of many quick changes', async () => {
    const store = new Store(root)
    await store.load()
    await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map((maxParallel) => store.saveSettings({ ...DEFAULT_SETTINGS, maxParallel })))
    expect(JSON.parse(await readFile(join(root, 'settings.json'), 'utf8')).maxParallel).toBe(8)
    expect((await readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })
  it('will not use an id as a path', async () => {
    const store = new Store(root)
    await store.load()
    await expect(store.getConversation('../settings')).rejects.toThrow()
    await expect(store.deleteConversation('../settings')).rejects.toThrow()
  })
})

describe('a whole run with the demo team', () => {
  const settings = withModels({ ...DEFAULT_SETTINGS, connections: [demo] }, demo, [
    { id: 'demo-coder', name: 'Coder', maxOutput: null }, { id: 'demo-writer', name: 'Writer', maxOutput: null }
  ])
  async function start(delay: number) {
    const store = new Store(root)
    await store.load()
    const messages: RunMessage[] = []
    const provider = new DemoProvider(delay)
    const runs = new Runs(store, (who, request) => provider.generate({ ...request, model: who.model, maxOutput: null }), (m) => messages.push(m), join(root, 'workspaces'))
    const conversation = await runs.start(null, 'Help me\nplease', settings)
    const finished = async () => {
      while (!messages.some((m) => m.events.some((e) => e.type === 'finished'))) await new Promise((r) => setTimeout(r, 5))
    }
    return { store, runs, conversation, messages, finished }
  }

  it('shows the window exactly what it saves', async () => {
    const { store, conversation, messages, finished } = await start(0)
    await finished()
    const saved = await store.getConversation(conversation.id)
    const shown = messages.flatMap((m) => m.events).reduce(applyEvent, newTurn(messages[0]!.turnId, 'Help me\nplease', conversation.turns[0]!.leadName, conversation.createdAt))
    expect(saved.turns[0]).toEqual(shown)
    expect(saved).toMatchObject({ title: 'Help me', turns: [{ status: 'done' }] })
    expect(saved.turns[0]!.tasks.every((t) => t.status === 'done')).toBe(true)
  })
  it('refuses a second message while one is running, and saves when stopped', async () => {
    const { store, runs, conversation } = await start(20)
    await expect(runs.start(conversation.id, 'again', settings)).rejects.toThrow(/Wait/)
    await runs.stop(conversation.id)
    expect((await store.getConversation(conversation.id)).turns[0]!.status).toBe('stopped')
  })
})

describe('where files go', () => {
  it('only promises they stay here when every model runs here', () => {
    const team = (kind: Connection['kind'], baseURL: string, model = 'qwen3:1.7b') =>
      withModels({ ...DEFAULT_SETTINGS, connections: [{ id: 'c', kind, label: 'x', baseURL }] }, { id: 'c', kind, label: 'x', baseURL }, [{ id: model, name: model, maxOutput: null }])
    const here = 'http://127.0.0.1:11434/v1'
    expect(staysLocal(team('ollama', here))).toBe(true)
    expect(staysLocal(team('ollama', here, 'gpt-oss:120b-cloud'))).toBe(false)
    expect(staysLocal(team('ollama', 'http://192.168.1.5:11434'))).toBe(false)
    expect(staysLocal(team('custom', here))).toBe(false)
    expect(staysLocal(team('anthropic', 'https://api.anthropic.com'))).toBe(false)
  })
})

describe('file changes across a conversation', () => {
  const settings = withModels({ ...DEFAULT_SETTINGS, connections: [demo] }, demo, [{ id: 'one', name: 'One', maxOutput: null }])

  async function begin() {
    const store = new Store(root)
    await store.load()
    const folder = join(await realpath(root), 'project')
    await mkdir(folder)
    await writeFile(join(folder, 'a.txt'), '1')
    let next = async (_use: (tool: string, input: object) => Promise<string>): Promise<void> => {}
    let done = (): void => {}
    const systems: string[] = []
    const runs = new Runs(store, async (_, request) => {
      systems.push(request.system)
      await next((name, input) => request.tools!.find((t) => t.name === name)!.run(input as never))
      return { text: 'ok', tokens: { input: 0, output: 0 }, truncated: false }
    }, (m) => { if (m.events.some((e) => e.type === 'finished')) done() }, join(root, 'workspaces'))
    const send = async (id: string | null, from: string, to: string) => {
      next = async (use) => void (await use('edit_file', { path: 'a.txt', old_text: from, new_text: to }))
      const finished = new Promise<void>((resolve) => { done = resolve })
      const started = await runs.start(id, 'edit it', settings, folder)
      await finished
      await new Promise((resolve) => setImmediate(resolve))
      return store.getConversation(started.id)
    }
    return { store, runs, send, systems, read: () => readFile(join(folder, 'a.txt'), 'utf8'), write: (text: string) => writeFile(join(folder, 'a.txt'), text) }
  }

  it('saves, undoes and saves again, but only once each', async () => {
    const { runs, send, read } = await begin()
    const { id, turns: [turn] } = await send(null, '1', '2')
    expect(await read()).toBe('1')
    await Promise.all([runs.settleChanges(id, turn!.id, 'applied'), runs.settleChanges(id, turn!.id, 'applied')])
    expect(await read()).toBe('2')
    await expect(runs.settleChanges(id, turn!.id, 'discarded')).rejects.toThrow(/already/)
    expect((await runs.settleChanges(id, turn!.id, 'undone')).turns[0]!.changesStatus).toBe('undone')
    expect(await read()).toBe('1')
    await runs.settleChanges(id, turn!.id, 'applied')
    expect(await read()).toBe('2')
  })
  it('will not save over, or undo over, someone’s own edits', async () => {
    const { runs, send, read, write } = await begin()
    const { id, turns: [turn] } = await send(null, '1', '2')
    await write('mine')
    await expect(runs.settleChanges(id, turn!.id, 'applied')).rejects.toThrow(/edited in the meantime/)
    await write('1')
    await runs.settleChanges(id, turn!.id, 'applied')
    await write('mine again')
    await expect(runs.settleChanges(id, turn!.id, 'undone')).rejects.toThrow(/edited in the meantime/)
    expect(await read()).toBe('mine again')
  })
  it('builds a follow-up on unsaved changes, and tells the AI what happened to them', async () => {
    const { runs, send, read, systems } = await begin()
    const first = await send(null, '1', '2')
    const second = await send(first.id, '2', '3')
    expect(second.turns.map((t) => t.changesStatus)).toEqual(['carried', 'proposed'])
    expect(second.turns[1]!.changes).toEqual([{ path: 'a.txt', before: '1', after: '3' }])
    expect(systems[1]).toContain('unsaved changes from earlier')
    expect(second.turns[0]!.changes).toHaveLength(1)
    await expect(runs.settleChanges(first.id, first.turns[0]!.id, 'applied')).rejects.toThrow(/already/)
    await runs.settleChanges(first.id, second.turns[1]!.id, 'applied')
    expect(await read()).toBe('3')
    await send(first.id, '3', '4')
    expect(systems[2]).toContain('The user saved the earlier changes')
  })
  it('opens conversations saved before file support', async () => {
    const { store } = await begin()
    const id = crypto.randomUUID()
    const { folder: _f, changes: _c, changesStatus: _s, ...oldTurn } = newTurn('t', 'hi', 'One', 0)
    await writeFile(join(root, 'conversations', `${id}.json`), JSON.stringify({ id, title: 'Old', createdAt: 0, updatedAt: 0, turns: [{ ...oldTurn, status: 'done', answer: 'yes' }] }))
    expect((await store.getConversation(id)).turns[0]).toMatchObject({ answer: 'yes', folder: null, changes: [] })
  })
})
