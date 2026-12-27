import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isAgentSetting } from '../agents/known'
import type { Checkout } from '../providers/types'
import type { Draft } from './draft'
import { FileProblem, Folder } from './folder'

const MAX_TOTAL = 100_000_000

/**
 * A private copy of the attached folder, for agents that edit files themselves. Their edits
 * are compared with a second, untouched copy and brought into the draft for review.
 */
export class Workspace implements Checkout {
  private constructor(
    private readonly draft: Draft, private readonly task: string,
    private readonly root: string, readonly dir: string, private readonly original: string
  ) {}

  static async open(draft: Draft, task: string, parent: string): Promise<Workspace> {
    await mkdir(parent, { recursive: true })
    const root = join(await realpath(parent), crypto.randomUUID())
    const workspace = new Workspace(draft, task, root, join(root, 'files'), join(root, 'original'))
    try {
      await workspace.fill()
      return workspace
    } catch (error) {
      await workspace.remove()
      throw error
    }
  }

  private async fill(): Promise<void> {
    await Promise.all([mkdir(this.dir, { recursive: true }), mkdir(this.original, { recursive: true })])
    const { paths, complete } = await this.draft.paths()
    if (!complete) throw new FileProblem('This folder has too many files to copy for an agent. Attach a smaller one.')
    let total = 0
    for (const path of paths) {
      if (isAgentSetting(path)) continue
      const unsaved = this.draft.unsaved(path)
      const source = join(this.draft.folder.root, path)
      total += unsaved === undefined ? (await stat(source)).size : unsaved.length
      if (total > MAX_TOTAL) throw new FileProblem('This folder is too big to copy for an agent (over 100 MB). Attach a smaller one.')
      for (const copy of [join(this.dir, path), join(this.original, path)]) {
        await mkdir(dirname(copy), { recursive: true })
        if (unsaved === undefined) await copyFile(source, copy, constants.COPYFILE_FICLONE)
        else await writeFile(copy, unsaved)
      }
    }
  }

  async collect(): Promise<string[]> {
    const edited = new Folder(this.dir)
    const original = new Folder(this.original)
    const [now, before] = await Promise.all([edited.walk(), original.walk()])
    const unusable: string[] = []
    for (const path of now.paths) {
      if (isAgentSetting(path)) continue
      const [next, previous] = await Promise.all([this.dir, this.original].map((root) => readFile(join(root, path)).catch(() => null)))
      if (!next || previous?.equals(next)) continue
      try {
        await this.draft.adopt(path, await original.read(path), (await edited.read(path))!, this.task)
      } catch (error) {
        if (!(error instanceof FileProblem)) throw error
        unusable.push(path)
      }
    }
    const missing: string[] = []
    for (const path of before.paths) if (!(await lstat(join(this.dir, path)).catch(() => null))) missing.push(path)
    return [
      ...(unusable.length > 0 ? [`These changes were left out, because the files aren't plain text or clash with other edits: ${unusable.join(', ')}.`] : []),
      ...(missing.length > 0 ? [`It deleted ${missing.join(', ')} from its copy. Nothing is deleted from your folder.`] : [])
    ]
  }

  async remove(): Promise<void> {
    await rm(this.root, { recursive: true, force: true })
  }
}
