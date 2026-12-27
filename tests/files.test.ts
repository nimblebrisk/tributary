import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Draft } from '../src/main/files/draft'
import { checkFolder, Folder } from '../src/main/files/folder'
import { isPrivate } from '../src/main/files/private'
import { fileTools } from '../src/main/files/tools'
import { runTool } from '../src/main/providers/steps'
import { linkFile, linkFolder } from './links'

const isWindows = process.platform === 'win32'

let base: string
let root: string
let folder: Folder
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'tributary-files-')))
  root = join(base, 'project')
  await mkdir(root)
  folder = new Folder(root)
})
afterEach(() => rm(base, { recursive: true }))

const put = async (path: string, content: string | Uint8Array): Promise<void> => {
  await mkdir(dirname(join(base, path)), { recursive: true })
  await writeFile(join(base, path), content)
}
const disk = (path: string): Promise<string> => readFile(join(root, path), 'utf8')

describe('staying inside the folder', () => {
  it('refuses every way out', async () => {
    await put('outside/secret.txt', 'secret')
    await put('project-other/x.txt', 'x') // shares a prefix with the real folder's name
    await linkFolder(join(base, 'outside'), join(root, 'link'))
    const hasFileLink = await linkFile(join(base, 'outside/secret.txt'), join(root, 'file-link'))
    for (const path of ['../outside/secret.txt', '/etc/passwd', join(base, 'project-other/x.txt'), '..', 'a/../../outside/secret.txt', 'link/secret.txt', 'link/new.txt', 'link/deep/er/new.txt', ...(hasFileLink ? ['file-link'] : [])]) {
      await expect(folder.locate(path), path).rejects.toThrow(/outside/)
    }
  })
  it('refuses broken links, which could create files elsewhere', async () => {
    await linkFolder(join(base, 'not-there-yet'), join(root, 'broken'))
    await expect(folder.locate('broken')).rejects.toThrow(/can't be opened/)
    await expect(folder.replace([{ path: 'broken', from: null, to: 'x' }])).rejects.toThrow()
    expect(await readdir(base)).toEqual(['project'])
  })
  it('accepts ordinary paths, new ones, and full paths that point inside', async () => {
    await put('project/src/a.ts', '')
    expect(await folder.locate('src/a.ts')).toBe('src/a.ts')
    expect(await folder.locate('./src/../src/a.ts')).toBe('src/a.ts')
    expect(await folder.locate(join(root, 'src/a.ts'))).toBe('src/a.ts')
    expect(await folder.locate('new/deep/b.ts')).toBe('new/deep/b.ts')
    expect(await folder.locate('.')).toBe('')
  })
  it('keeps secrets and git internals private, even through a link', async () => {
    for (const path of ['.env', '.env.local', 'sub/.ENV', 'key.pem', 'id_rsa', 'id_ed25519.pub', '.npmrc', 'credentials.json', 'secrets.yaml', '.git/hooks/pre-commit', '.ssh/config', '.env.', '.env ', '.env::$DATA', '.git./config', 'key.pem:x', '.envrc', 'prod.env', 'service-account.json', 'service_account_prod.json', 'client_secret_1.json', '.docker/config.json', 'infra/terraform.tfstate']) {
      expect(isPrivate(path), path).toBe(true)
      await expect(folder.locate(path), path).rejects.toThrow(/private/)
    }
    for (const path of ['example.env', '.docker/Dockerfile', 'config.json', 'src/service-account.ts', '.env.example', 'environment.ts', 'keyboard.ts', 'src/secrets-page.tsx', '.gitignore']) expect(isPrivate(path), path).toBe(false)
    await put('project/.env', 'TOKEN=1')
    if (await linkFile(join(root, '.env'), join(root, 'innocent.txt'))) await expect(folder.locate('innocent.txt')).rejects.toThrow(/private/)
    await put('project/.ssh/config', 'x')
    await linkFolder(join(root, '.ssh'), join(root, 'innocent'))
    await expect(folder.locate('innocent/config')).rejects.toThrow(/private/)
  })
  it('refuses folders that are too broad or sensitive', async () => {
    const appData = join(base, 'config/app')
    await mkdir(appData, { recursive: true })
    // On Windows, "/" is the drive this runs from, which may not be the one with the home folder.
    for (const path of [homedir(), '/', join(base, 'config'), appData]) await expect(checkFolder(path, appData), path).rejects.toThrow()
    await expect(checkFolder(join(base, 'gone'), appData)).rejects.toThrow(/can’t be found/)
    expect(await checkFolder(root, appData)).toBe(root)
  })
})

describe('listing', () => {
  it('leaves out ignored, private and generated files, and links', async () => {
    for (const path of ['a.ts', 'keep.log', 'b.log', '.env', 'node_modules/x/i.js', 'dist/out.js', 'sub/c.ts', 'sub/tmp/d.ts', 'tmp/e.ts']) await put(`project/${path}`, 'x')
    await put('project/.gitignore', '*.log\n!keep.log\n/dist\n')
    await put('project/sub/.gitignore', 'tmp/\n')
    await linkFolder(root, join(root, 'loop'))
    expect((await folder.walk()).paths).toEqual(['.gitignore', 'a.ts', 'keep.log', 'sub/.gitignore', 'sub/c.ts', 'tmp/e.ts'])
  })
})

describe('the draft', () => {
  it('never touches the disk', async () => {
    await put('project/a.txt', 'one two')
    const draft = new Draft(folder)
    await draft.edit('a.txt', 'two', 'three', 't')
    await draft.write('new/b.txt', 'hi', 't')
    expect(await disk('a.txt')).toBe('one two')
    expect(await readdir(root)).toEqual(['a.txt'])
    expect(draft.changes()).toEqual([{ path: 'a.txt', before: 'one two', after: 'one three' }, { path: 'new/b.txt', before: null, after: 'hi' }])
    expect(await draft.read('a.txt', 1, 'other')).toContain('one three')
    expect(await draft.list('')).toBe('a.txt\nnew/b.txt')
    expect(await draft.search('THREE')).toBe('a.txt:1: one three')
  })
  it('only edits text it can place exactly', async () => {
    await put('project/a.txt', 'x\nx\ny')
    const draft = new Draft(folder)
    await expect(draft.edit('a.txt', 'z', '', 't')).rejects.toThrow(/wasn't found/)
    await expect(draft.edit('a.txt', '', 'q', 't')).rejects.toThrow(/wasn't found/)
    await expect(draft.edit('a.txt', 'x', 'q', 't')).rejects.toThrow(/2 times/)
    await expect(draft.edit('none.txt', 'x', 'q', 't')).rejects.toThrow(/no file/)
    await draft.edit('a.txt', 'y', "$& $1 $'", 't')
    expect(draft.changes()[0]!.after).toBe("x\nx\n$& $1 $'")
  })
  it('keeps Windows line endings and byte order marks', async () => {
    await put('project/a.txt', '\uFEFFone\r\ntwo\r\n')
    const draft = new Draft(folder)
    await draft.edit('a.txt', 'one\ntwo', 'one\n1.5\ntwo', 't')
    expect(draft.changes()[0]!.after).toBe('\uFEFFone\r\n1.5\r\ntwo\r\n')
  })
  it('will not overwrite a file that was not read in full', async () => {
    await put('project/a.txt', 'line of text\n'.repeat(5000))
    const draft = new Draft(folder)
    await expect(draft.write('a.txt', 'gone', 't')).rejects.toThrow(/Read all of it/)
    expect(await draft.read('a.txt', 1, 't')).toContain('[Continues.')
    await expect(draft.write('a.txt', 'gone', 't')).rejects.toThrow(/Read all of it/)
    await put('project/b.txt', 'short')
    await draft.read('b.txt', 1, 't')
    await expect(draft.write('b.txt', 'x', 'someone-else')).rejects.toThrow(/Read all of it/)
    await draft.write('b.txt', 'longer', 't')
    expect(draft.changes().map((c) => c.path)).toEqual(['b.txt'])
  })
  it('refuses files that are not plain text', async () => {
    await put('project/bin', new Uint8Array([1, 0, 2]))
    await put('project/latin', new Uint8Array([0x63, 0x61, 0x66, 0xe9]))
    await put('project/big', 'x'.repeat(1_000_001))
    const draft = new Draft(folder)
    await expect(draft.read('bin', 1, 't')).rejects.toThrow(/plain text/)
    await expect(draft.read('latin', 1, 't')).rejects.toThrow(/plain text/)
    await expect(draft.read('big', 1, 't')).rejects.toThrow(/too big/)
  })
  it('takes back a failed task’s edits without losing anyone else’s', async () => {
    await put('project/a.txt', 'a b')
    const draft = new Draft(folder)
    await draft.edit('a.txt', 'a', 'A', 'good')
    await draft.edit('a.txt', 'b', 'B', 'bad')
    await draft.write('junk.txt', 'junk', 'bad')
    draft.rollback('bad')
    expect(draft.changes()).toEqual([{ path: 'a.txt', before: 'a b', after: 'A b' }])
  })
  it('explains problems to the AI instead of failing', async () => {
    const steps: string[] = []
    const tools = fileTools(new Draft(folder), 't', (text) => steps.push(text))
    expect(await runTool(tools, 'read_file', { path: '../../etc/passwd', from_line: 1 })).toMatchObject({ failed: true, text: expect.stringContaining('outside') })
    expect(await runTool(tools, 'read_file', { path: 5 })).toMatchObject({ failed: true })
    expect(await runTool(tools, 'delete_file', {})).toMatchObject({ failed: true })
    expect(steps).toEqual([])
    expect(await runTool(tools, 'write_file', { path: 'a.txt', content: 'x' })).toEqual({ failed: false, text: 'Created a.txt.' })
    expect(steps).toEqual(['Wrote a.txt'])
    await runTool(tools, 'list_files', { folder: '.' })
    expect(steps[1]).toBe('Looked through the files')
  })
})

describe('saving', () => {
  it('saves and takes back, keeping permissions', async () => {
    await put('project/run.sh', 'old')
    await chmod(join(root, 'run.sh'), 0o755)
    const edits = [{ path: 'run.sh', from: 'old', to: 'new' }, { path: 'deep/er/b.txt', from: null, to: 'b' }]
    await folder.replace(edits)
    expect([await disk('run.sh'), await disk('deep/er/b.txt')]).toEqual(['new', 'b'])
    if (!isWindows) expect((await stat(join(root, 'run.sh'))).mode & 0o777).toBe(0o755)
    await folder.replace(edits.map(({ path, from, to }) => ({ path, from: to, to: from })))
    expect(await disk('run.sh')).toBe('old')
    await expect(disk('deep/er/b.txt')).rejects.toThrow()
  })
  it('changes nothing if any file was edited or created in the meantime', async () => {
    await put('project/a.txt', 'a')
    await put('project/b.txt', 'edited by the user')
    await expect(folder.replace([{ path: 'a.txt', from: 'a', to: 'A' }, { path: 'b.txt', from: 'b', to: 'B' }])).rejects.toThrow(/b\.txt/)
    await expect(folder.replace([{ path: 'a.txt', from: null, to: 'A' }])).rejects.toThrow(/a\.txt/)
    expect([await disk('a.txt'), await disk('b.txt')]).toEqual(['a', 'edited by the user'])
  })
  // Windows has no read-only folders to try this with.
  it.skipIf(isWindows)('puts everything back if one file cannot be saved', async () => {
    await put('project/a.txt', 'a')
    await mkdir(join(root, 'locked'))
    await chmod(join(root, 'locked'), 0o555)
    await expect(folder.replace([{ path: 'a.txt', from: 'a', to: 'A' }, { path: 'locked/b.txt', from: null, to: 'B' }])).rejects.toThrow(/Everything was put back/)
    expect(await disk('a.txt')).toBe('a')
    await chmod(join(root, 'locked'), 0o755)
  })
  it('notices a folder swapped for a link after the draft was made', async () => {
    await put('project/sub/a.txt', 'same')
    await put('outside/a.txt', 'same')
    await rm(join(root, 'sub'), { recursive: true })
    await linkFolder(join(base, 'outside'), join(root, 'sub'))
    await expect(folder.replace([{ path: 'sub/a.txt', from: 'same', to: 'hacked' }])).rejects.toThrow(/outside/)
    expect(await readFile(join(base, 'outside/a.txt'), 'utf8')).toBe('same')
  })
})
