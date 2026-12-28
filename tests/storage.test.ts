import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RunMessage } from '@shared/ipc'
import { applyEvent, newTurn } from '@shared/run'
import { DEFAULT_SETTINGS, type Connection, type Conversation } from '@shared/types'
import { staysLocal } from '../src/shared/providers'
import { DemoProvider } from '../src/main/providers/demo'
import { WaitingFiles } from '../src/main/files/attachments'
import type { GenerateRequest } from '../src/main/providers/types'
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
  it('refuses to send a key unencrypted across the internet', () => {
    expect(() => checkServerURL('http://example.com/v1', true)).toThrow(/https/)
    // Public names and addresses that look local at first.
    for (const host of [
      '10.example.com', '127.example.com', '192.168.example.com', '172.16.example.com', 'localhost.example.com', 'local.example.com', '127.0.0.1.example.com',
      '172.32.0.1', '11.0.0.1', '8.8.8.8', '134744072', '[2001:4860:4860::8888]', '[::ffff:8.8.8.8]'
    ]) expect(() => checkServerURL(`http://${host}/v1`, true), host).toThrow(/https/)
    for (const local of [
      'http://localhost:1234/v1', 'http://192.168.1.5/v1', 'http://10.0.0.2/v1', 'http://172.31.9.9/v1', 'http://[::1]:8080/v1', 'http://[fd12::1]/v1', 'http://nas.local/v1', 'http://nas:8080/v1', 'http://ai.localhost/v1'
    ]) {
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
    const conversation = await runs.start(null, { prompt: 'Help me\nplease' }, settings)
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
    await expect(runs.start(conversation.id, { prompt: 'again' }, settings)).rejects.toThrow(/Wait/)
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
      return { text: 'ok', truncated: false }
    }, (m) => { if (m.events.some((e) => e.type === 'finished')) done() }, join(root, 'workspaces'))
    const edit = async (from: string, to: string, begin: () => Promise<Conversation>) => {
      next = async (use) => void (await use('edit_file', { path: 'a.txt', old_text: from, new_text: to }))
      const finished = new Promise<void>((resolve) => { done = resolve })
      const started = await begin()
      await finished
      await new Promise((resolve) => setImmediate(resolve))
      return store.getConversation(started.id)
    }
    const send = (id: string | null, from: string, to: string) => edit(from, to, () => runs.start(id, { prompt: 'edit it', folder }, settings))
    const redo = (id: string, turnId: string, from: string, to: string) => edit(from, to, () => runs.redo(id, turnId, null, settings, async (path) => path))
    return { store, runs, send, redo, systems, read: () => readFile(join(folder, 'a.txt'), 'utf8'), write: (text: string) => writeFile(join(folder, 'a.txt'), text) }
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
  it('goes back to the unsaved changes an answer started from when it is redone', async () => {
    const { runs, send, read, redo } = await begin()
    const first = await send(null, '1', '2')
    const second = await send(first.id, '2', '3')
    const again = await redo(first.id, second.turns[1]!.id, '2', '4')
    expect(again.turns.map((t) => t.changesStatus)).toEqual(['carried', 'proposed'])
    expect(again.turns[1]!.changes).toEqual([{ path: 'a.txt', before: '1', after: '4' }])
    // Once saved, it's the files on disk that count.
    await runs.settleChanges(first.id, again.turns[1]!.id, 'applied')
    const last = await redo(first.id, again.turns[1]!.id, '4', '5')
    expect(last.turns.map((t) => t.changesStatus)).toEqual(['applied', 'proposed'])
    expect(last.turns[1]!.changes).toEqual([{ path: 'a.txt', before: '4', after: '5' }])
    expect(await read()).toBe('4')
    // The first answer's changes were saved as part of a later version, so they can't be undone on their own.
    await expect(runs.settleChanges(first.id, last.turns[0]!.id, 'undone')).rejects.toThrow(/edited in the meantime/)
  })
  it('opens conversations saved before file support', async () => {
    const { store } = await begin()
    const id = crypto.randomUUID()
    const { folder: _f, attachments: _a, cost: _p, changes: _c, changesStatus: _s, ...oldTurn } = newTurn('t', 'hi', 'One', 0)
    await writeFile(join(root, 'conversations', `${id}.json`), JSON.stringify({ id, title: 'Old', createdAt: 0, updatedAt: 0, turns: [{ ...oldTurn, status: 'done', answer: 'yes' }] }))
    expect((await store.getConversation(id)).turns[0]).toMatchObject({ answer: 'yes', folder: null, attachments: [], changes: [] })
  })
})

describe('files sent with a message', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
  const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

  it('takes images and text, and turns away everything else', () => {
    const waiting = new WaitingFiles()
    expect(waiting.add('cat.png', png)).toMatchObject({ name: 'cat.png', kind: 'image' })
    // Goes by what's inside, not by the name.
    expect(waiting.add('notes.png', bytes('hello'))).toMatchObject({ kind: 'text' })
    expect(() => waiting.add('a.pdf', new Uint8Array([0x25, 0x50, 0x44, 0x46, 0xff, 0xfe]))).toThrow(/Only images and text/)
    expect(() => waiting.add('zeros', new Uint8Array(4))).toThrow(/Only images and text/)
    expect(() => waiting.add('long.txt', bytes('a'.repeat(400_001)))).toThrow(/too long/)
    expect(() => waiting.add('big.png', new Uint8Array([...png, ...new Uint8Array(3_600_000)]))).toThrow(/too big/)
    expect(() => waiting.get(['made-up'])).toThrow(/Add it again/)
  })

  async function begin(images: (boolean | undefined)[]) {
    const store = new Store(root)
    await store.load()
    const settings = withModels({ ...DEFAULT_SETTINGS, connections: [demo] }, demo, images.map((able, i) => ({ id: `m${i}`, name: `M${i}`, maxOutput: null, images: able })))
    const requests: { model: string; messages: GenerateRequest['messages'] }[] = []
    let hold = Promise.resolve()
    const finishedTurns: string[] = []
    const runs = new Runs(store, async (who, request) => {
      requests.push({ model: who.model, messages: request.messages })
      await hold
      request.signal.throwIfAborted()
      const text = request.schema ? 'no plan' : `answer ${requests.length}`
      request.onText?.(text)
      return { text, truncated: false }
    }, () => {}, join(root, 'workspaces'), (conversation) => finishedTurns.push(conversation.turns.at(-1)!.id))
    const done = async (id: string) => {
      const { turns } = await runs.getConversation(id)
      while (!finishedTurns.includes(turns.at(-1)!.id)) await new Promise((r) => setTimeout(r, 2))
      return store.getConversation(id)
    }
    const waiting = new WaitingFiles()
    const files = (...list: [string, Uint8Array][]) => waiting.get(list.map(([name, data]) => waiting.add(name, data).id))
    return { store, runs, settings, requests, done, files, block: () => { let release = (): void => {}; hold = new Promise((r) => { release = r }); return () => release() } }
  }
  const same = async (folder: string): Promise<string> => folder

  it('gives them to the AI with that message, and again with follow-ups', async () => {
    const { store, runs, settings, requests, done, files } = await begin([undefined])
    const { id } = await runs.start(null, { prompt: 'Look', files: files(['cat.png', png], ['notes.txt', bytes('the notes')]) }, settings)
    await done(id)
    await runs.start(id, { prompt: 'And?' }, settings)
    await done(id)
    for (const { messages } of requests) {
      expect(messages[0]!.content).toBe('Look\n\n<attached_file name="notes.txt">\nthe notes\n</attached_file>')
      expect(messages[0]!.images).toEqual([{ name: 'cat.png', type: 'image/png', data: Buffer.from(png).toString('base64') }])
    }
    expect(requests[1]!.messages[2]).toEqual({ role: 'user', content: 'And?' })
    const folder = join(root, 'attachments', id)
    expect(await readdir(folder)).toHaveLength(2)
    expect(await readFile(join(root, 'conversations', `${id}.json`), 'utf8')).not.toContain('the notes')
    await runs.delete(id)
    expect(await readdir(join(root, 'attachments'))).toEqual([])
    expect(await store.listConversations()).toEqual([])
  })
  it('only asks members who can look at images, and says so', async () => {
    const { runs, settings, requests, done, files } = await begin([false, true])
    const started = await runs.start(null, { prompt: 'Look', files: files(['cat.png', png]) }, settings)
    const { turns: [turn] } = await done(started.id)
    expect(requests.map((r) => r.model)).toEqual(['m1'])
    expect(turn!.tasks[0]!.reason).toBe('The only one on your team who can look at images.')
  })
  it('prefers members known to see images over ones that might', async () => {
    const { runs, settings, requests, done, files } = await begin([undefined, undefined])
    const team = { ...settings, members: settings.members.map((m, i) => (i === 1 ? { ...m, model: 'gemini-4-helium' } : m)) }
    const { id } = await runs.start(null, { prompt: 'Look', files: files(['cat.png', png]) }, team)
    await done(id)
    expect(requests.map((r) => r.model)).toEqual(['gemini-4-helium'])
    // A follow-up may not be about the image, so everyone who might manage is back.
    await runs.start(id, { prompt: 'And?' }, team)
    await done(id)
    expect(new Set(requests.slice(1).map((r) => r.model)).size).toBe(2)
  })
  it('changes nothing if nobody can look at images', async () => {
    const { store, runs, settings, files } = await begin([false])
    await expect(runs.start(null, { prompt: 'Look', files: files(['cat.png', png]) }, settings)).rejects.toThrow(/Nobody on your team can look/)
    expect(await store.listConversations()).toEqual([])
  })
  it('names an earlier image to someone who can’t see it', async () => {
    const { runs, settings, requests, done, files } = await begin([true])
    const { id } = await runs.start(null, { prompt: 'Look', files: files(['cat.png', png]) }, settings)
    await done(id)
    const blind = { ...settings, members: settings.members.map((m) => ({ ...m, images: false })) }
    await runs.start(id, { prompt: 'And?' }, blind)
    await done(id)
    expect(requests[1]!.messages[0]).toEqual({ role: 'user', content: '[The user attached an image, "cat.png", which you can\'t see.]\n\nLook' })
  })

  it('answers an edited message again, dropping what came after it', async () => {
    const { runs, settings, requests, done, files } = await begin([undefined])
    const { id } = await runs.start(null, { prompt: 'First', files: files(['a.txt', bytes('A')]) }, settings)
    await done(id)
    await runs.start(id, { prompt: 'Second', files: files(['b.txt', bytes('B')]) }, settings)
    const before = await done(id)
    await runs.redo(id, before.turns[0]!.id, 'First, but better', settings, same)
    const after = await done(id)
    expect(after).toMatchObject({ title: 'First, but better', turns: [{ prompt: 'First, but better', status: 'done', answer: 'answer 3' }] })
    expect(after.turns).toHaveLength(1)
    expect(requests[2]!.messages).toEqual([{ role: 'user', content: 'First, but better\n\n<attached_file name="a.txt">\nA\n</attached_file>' }])
    expect(await readdir(join(root, 'attachments', id))).toEqual([before.turns[0]!.attachments[0]!.id])
    await expect(runs.redo(id, before.turns[1]!.id, null, settings, same)).rejects.toThrow(/no longer there/)
  })
  it('keeps a new name given while it’s being answered', async () => {
    const { store, runs, settings, done, block } = await begin([undefined])
    const release = block()
    const { id } = await runs.start(null, { prompt: 'First' }, settings)
    await runs.rename(id, 'My name')
    expect(await runs.listConversations()).toMatchObject([{ title: 'My name' }])
    release()
    expect(await done(id)).toMatchObject({ title: 'My name', turns: [{ status: 'done' }] })
    // A name you chose survives editing the first message.
    await runs.redo(id, (await store.getConversation(id)).turns[0]!.id, 'Other', settings, same)
    expect((await done(id)).title).toBe('My name')
    await runs.rename(id, 'Another')
    expect((await store.getConversation(id)).title).toBe('Another')
  })
  it('searches titles, messages and answers', async () => {
    const { runs, settings, done } = await begin([undefined])
    const one = await runs.start(null, { prompt: 'Plan a trip\nto the   Faroe Islands in the spring, by boat' }, settings)
    await done(one.id)
    const two = await runs.start(null, { prompt: 'Something else' }, settings)
    await done(two.id)
    const find = async (query: string) => (await runs.searchConversations(query)).map(({ title, excerpt }) => [title, excerpt])
    expect(await find('PLAN')).toEqual([['Plan a trip', '']])
    expect(await find('faroe islands')).toEqual([['Plan a trip', 'Plan a trip to the Faroe Islands in the spring, by boat']])
    expect(await find('spring')).toEqual([['Plan a trip', '…Faroe Islands in the spring, by boat']])
    expect(await find('answer 2')).toEqual([['Something else', 'answer 2']])
    expect(await find('zebra')).toEqual([])
  })
})
