import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findProgram, splitCommand } from '../src/main/agents/launch'
import { Draft } from '../src/main/files/draft'
import { Folder } from '../src/main/files/folder'
import { Workspace } from '../src/main/files/workspace'
import { AgentProvider, isAllowed } from '../src/main/providers/agent'
import { impatient } from '../src/main/providers/patience'
import type { GenerateRequest, Usage } from '../src/main/providers/types'
import { withModels } from '../src/main/team'
import { DEFAULT_SETTINGS, type Connection } from '../src/shared/types'
import { linkFolder } from './links'

let base: string
let root: string
let copies: string
let draft: Draft
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'tributary-agents-')))
  root = join(base, 'my project')
  copies = join(base, 'copies')
  draft = new Draft(new Folder(root))
  await put('a.txt', 'hello world\n')
  await put('old.txt', 'old')
})
afterEach(() => rm(base, { recursive: true }))

const put = async (path: string, content: string): Promise<void> => {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), content)
}
const fake = (mode: string, log = ''): AgentProvider => {
  const parts = [process.execPath, join(import.meta.dirname, 'fixtures/fake-agent.mjs'), mode, ...(log ? [log] : [])]
  const command = parts.map((part) => `"${part}"`).join(' ')
  return new AgentProvider({ id: 'f', kind: 'agent', label: 'Fake', baseURL: '', command }, copies)
}
const request = (extra: Partial<GenerateRequest> = {}): GenerateRequest => ({
  model: 'a/one', system: 'Be nice.', messages: [{ role: 'user', content: 'go' }], maxOutput: null, signal: new AbortController().signal, ...extra
})
const checkOut = () => Workspace.open(draft, 'task', copies)

describe('an agent’s copy of the folder', () => {
  it('leaves out secrets, ignored files, links and agent settings', async () => {
    for (const path of ['.env', 'dist/x.js', 'opencode.json', '.opencode/plugin/x.js', 'sub/.claude/settings.json', 'sub/b.txt', 'AGENTS.md']) await put(path, 'x')
    await put('.gitignore', 'dist\n')
    await linkFolder(tmpdir(), join(root, 'link'))
    const workspace = await checkOut()
    expect((await readdir(workspace.dir, { recursive: true })).toSorted()).toEqual(['.gitignore', 'AGENTS.md', 'a.txt', 'old.txt', 'sub', join('sub', 'b.txt')])
    await workspace.remove()
    expect(await readdir(copies)).toEqual([])
  })
  it('starts from unsaved work, and leaves the real folder alone', async () => {
    await draft.edit('a.txt', 'world', 'there', 'earlier')
    const workspace = await checkOut()
    expect(await readFile(join(workspace.dir, 'a.txt'), 'utf8')).toBe('hello there\n')
    await writeFile(join(workspace.dir, 'a.txt'), 'hello everyone\n')
    expect(await workspace.collect()).toEqual([])
    expect(draft.changes()).toEqual([{ path: 'a.txt', before: 'hello world\n', after: 'hello everyone\n' }])
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('hello world\n')
    draft.rollback('task')
    expect(draft.changes()[0]!.after).toBe('hello there\n')
  })
  it('combines edits made at the same time, and says so when they clash', async () => {
    await put('list.txt', '1\n2\n3\n4\n5\n6\n7\n8\n9\n')
    const workspace = await checkOut()
    await draft.edit('list.txt', '1\n', 'one\n', 'someone else')
    await draft.edit('a.txt', 'world', 'moon', 'someone else')
    await writeFile(join(workspace.dir, 'list.txt'), '1\n2\n3\n4\n5\n6\n7\n8\nnine\n')
    await writeFile(join(workspace.dir, 'a.txt'), 'hello sun\n')
    expect(await workspace.collect()).toEqual([expect.stringContaining('clash with other edits: a.txt')])
    expect(draft.changes().map((change) => change.after)).toEqual(['hello moon\n', 'one\n2\n3\n4\n5\n6\n7\n8\nnine\n'])
  })
  it('keeps Windows line endings exactly as the agent left them', async () => {
    await put('w.txt', 'a\r\nb\r\n')
    const workspace = await checkOut()
    await writeFile(join(workspace.dir, 'w.txt'), 'a\r\nB\r\n')
    await workspace.collect()
    expect(draft.changes()[0]!.after).toBe('a\r\nB\r\n')
  })
})

describe('talking to an agent', () => {
  it('brings its edits back for review, and reports what it did', async () => {
    const steps: string[] = []
    const used: Usage[] = []
    const result = await fake('edit').generate(request({ model: 'a/two', checkOut, onActivity: (text) => steps.push(text), onUsage: (usage) => used.push(usage) }))
    expect(result).toMatchObject({ text: '[a/two]Looking.\n\nDone.', truncated: false })
    expect(used).toMatchObject([{ input: 7, output: 3, cost: 0.02 }])
    expect(steps).toEqual(['Edited a.txt'])
    expect(draft.changes()).toEqual([
      { path: 'a.txt', before: 'hello world\n', after: 'hello allow_once\n' }, { path: 'new.txt', before: null, after: 'new' }
    ])
    expect(result.notes).toEqual([expect.stringContaining('picture.png'), expect.stringContaining('deleted old.txt from its copy')])
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('hello world\n')
    expect(await readdir(copies)).toEqual([])
  })
  it('refuses commands, and keeps nothing from a run that failed', async () => {
    await expect(fake('shell').generate(request({ checkOut }))).rejects.toThrow('Fake stopped after it wasn\'t allowed to run a command.')
    expect(draft.changes()).toEqual([])
    expect(await readdir(copies)).toEqual([])
  })
  it('lists its models, and passes on the conversation', async () => {
    expect(await fake('chat').listModels()).toEqual([{ id: 'a/one', name: 'A / One', maxOutput: null }, { id: 'a/two', name: 'A / Two', maxOutput: null }])
    const log = join(base, 'log')
    const messages = [{ role: 'user' as const, content: 'first' }, { role: 'assistant' as const, content: 'reply' }, { role: 'user' as const, content: 'second' }]
    expect((await fake('chat', log).generate(request({ messages }))).text).toBe('hello')
    expect(await readFile(log, 'utf8')).toMatch(/Be nice\.[\s\S]*no files[\s\S]*<user>\nfirst\n<\/user>\n<assistant>\nreply[\s\S]*second$/)
    await expect(fake('chat').generate(request({ model: 'gone' }))).rejects.toMatchObject({ kind: 'missing' })
  })
  it('gives up on an agent that goes silent, and cleans up', async () => {
    await expect(impatient(fake('hang'), 'Fake').generate(request({ checkOut, patience: 1500 }))).rejects.toMatchObject({ kind: 'offline', message: 'Fake took too long to respond.' })
    expect(await readdir(copies)).toEqual([])
  })
  it('passes on images only if it takes them', async () => {
    const messages = [{ role: 'user' as const, content: 'look', images: [{ name: 'cat.png', type: 'image/png' as const, data: 'QUJD' }] }]
    expect((await fake('sees').generate(request({ messages }))).text).toBe('image/png QUJD, text')
    await expect(fake('chat').generate(request({ messages }))).rejects.toThrow('Fake can\'t look at images.')
    // An image from earlier in the conversation shouldn't stop it from answering now.
    const log = join(base, 'log')
    await fake('chat', log).generate(request({ messages: [...messages, { role: 'assistant', content: 'a cat' }, { role: 'user', content: 'thanks' }] }))
    expect(await readFile(log, 'utf8')).toContain('[The user attached an image, "cat.png"')
  })
  it('explains what went wrong', async () => {
    await expect(fake('signed-out').listModels()).rejects.toMatchObject({ kind: 'auth' })
    await expect(fake('no-models').listModels()).rejects.toThrow('Fake has no models to use yet. Sign in to it')
    await expect(fake('crash').generate(request())).rejects.toThrow('Fake closed unexpectedly. out of memory')
    const missing = new AgentProvider({ id: 'm', kind: 'agent', label: 'Ghost', baseURL: '', command: 'no-such-program-here' }, copies)
    await expect(missing.listModels()).rejects.toMatchObject({ kind: 'missing' })
  })
  it('stops when asked, and leaves nothing running or behind', async () => {
    const log = join(base, 'log')
    const abort = new AbortController()
    const started = Date.now()
    await expect(fake('hang', log).generate(request({ checkOut, signal: abort.signal, onText: () => abort.abort() }))).rejects.toMatchObject({ name: 'AbortError' })
    expect(Date.now() - started).toBeLessThan(4000)
    expect(await readFile(log, 'utf8')).toContain('CANCELLED')
    expect(await readdir(copies)).toEqual([])
  })
  describe.skipIf(process.platform === 'win32')('that it knows', () => {
    const path = process.env['PATH']
    afterEach(() => { process.env['PATH'] = path })
    const known = async (mode: string, log = ''): Promise<AgentProvider> => {
      const script = join(base, 'opencode')
      await writeFile(script, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, 'fixtures/fake-agent.mjs')}" ${mode} "${log}"\n`)
      await chmod(script, 0o755)
      process.env['PATH'] = `${base}:${path}`
      return new AgentProvider({ id: 'o', kind: 'opencode', label: 'opencode', baseURL: '' }, copies, 1500)
    }
    it('refuses versions it wasn’t tested with', async () => {
      await expect((await known('chat')).listModels()).rejects.toThrow(/works with opencode version 2, but found 1\.0\.0/)
    })
    it('waits for it to load our rules and its models', async () => {
      expect((await (await known('rules-late')).generate(request({ model: 'a/two' }))).text).toBe('[a/two]hello')
    })
    it('gives it no work if it never loads our rules', async () => {
      const log = join(base, 'log')
      await writeFile(log, '')
      await expect((await known('rules-never', log)).generate(request())).rejects.toThrow(/didn't accept Tributary's safety rules/)
      expect(await readFile(log, 'utf8')).toBe('')
    })
  })
})

describe('permission answers', () => {
  const at = (...paths: string[]) => paths.map((path) => ({ path }))
  it('allows looking and editing inside the copy only', () => {
    expect(isAllowed({ kind: 'edit', locations: at('/w/a.txt', '/w/sub/b.txt') }, '/w', true)).toBe(true)
    expect(isAllowed({ kind: 'read', locations: at('a.txt') }, '/w', false)).toBe(true)
    expect(isAllowed({ kind: 'edit', locations: at('/w/a.txt') }, '/w', false)).toBe(false)
    for (const locations of [at('/w/a.txt', '/etc/passwd'), at('/w-other/a'), at('../x'), at('/w/../x'), []]) {
      expect(isAllowed({ kind: 'edit', locations }, '/w', true), JSON.stringify(locations)).toBe(false)
    }
    for (const kind of ['execute', 'fetch', 'other', 'switch_mode'] as const) expect(isAllowed({ kind, locations: at('/w/a') }, '/w', true), kind).toBe(false)
    expect(isAllowed({ locations: at('/w/a') }, '/w', true)).toBe(false)
  })
})

describe('setting agents up', () => {
  it('splits typed commands and finds programs', async () => {
    expect(splitCommand(' "/my apps/agent" --acp \'two words\' x ')).toEqual(['/my apps/agent', '--acp', 'two words', 'x'])
    expect(splitCommand('  ')).toEqual([])
    expect(await findProgram(process.execPath)).toBe(process.execPath)
    expect(await findProgram('no-such-program-here')).toBeNull()
  })
  it('names members after the agent running them, and rates them for the model they use', () => {
    const connection: Connection = { id: 'c', kind: 'opencode', label: 'opencode', baseURL: '' }
    const settings = withModels({ ...DEFAULT_SETTINGS, connections: [connection] }, connection, [{ id: 'x/big', name: 'OpenCode / Big Pickle', maxOutput: null }])
    expect(settings.members[0]).toMatchObject({ name: 'opencode: Big Pickle', strengths: { coding: 4, quick: 1 } })
  })
})
