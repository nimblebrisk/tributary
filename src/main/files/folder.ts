import { lstat, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import ignore, { type Ignore } from 'ignore'
import { isPrivate, SKIPPED_FOLDERS } from './private'

/** A problem to report back to the AI (or the user) in plain words, so it can try something else. */
export class FileProblem extends Error {}

const MAX_BYTES = 1_000_000
const MAX_FILES = 5_000

const inside = (root: string, path: string): boolean => {
  const way = relative(root, path)
  return way === '' || (way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way))
}
const isMissing = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')

/** Checks a folder the user picked. Throws with a message for them if it shouldn't be shared with AIs. */
export async function checkFolder(path: string, appData: string): Promise<string> {
  const real = await realpath(path).catch(() => null)
  if (!real || !(await stat(real)).isDirectory()) throw new Error('That folder can’t be found. It may have been moved or unplugged.')
  if (dirname(real) === real) throw new Error('That’s a whole drive. Pick a folder for one project instead.')
  if (inside(real, await realpath(homedir()))) {
    throw new Error('That covers your whole home folder or more. Pick a folder for one project instead.')
  }
  if (inside(appData, real) || inside(real, appData) || isPrivate(real.split(sep).join('/'))) {
    throw new Error('That folder holds private settings or keys, so it can’t be shared with AIs.')
  }
  return real
}

/** Everything that touches the disk. Every path is confined to one folder, including through links. */
export class Folder {
  /** `root` must be a real path, as returned by checkFolder. */
  constructor(readonly root: string) {}

  /** Turns a path from an AI into one relative to the folder, or throws if it isn't allowed. */
  async locate(path: string): Promise<string> {
    const target = resolve(this.root, path.replaceAll('\0', ''))
    if (!inside(this.root, target)) throw new FileProblem(`"${path}" is outside the attached folder.`)
    // Follow links in whatever part of the path already exists, then add back the part that doesn't.
    let real = target
    for (let known = target, rest = ''; ; known = dirname(known)) {
      const found = await realpath(known).catch(() => null)
      if (found) {
        real = join(found, rest)
        break
      }
      // Something is there but can't be followed, such as a broken link. Writing to it could end up anywhere.
      if (await lstat(known).catch(() => null)) throw new FileProblem(`"${path}" can't be opened.`)
      rest = join(relative(dirname(known), known), rest)
    }
    if (!inside(this.root, real)) throw new FileProblem(`"${path}" links to somewhere outside the attached folder.`)
    const local = relative(this.root, real).split(sep).join('/')
    if (isPrivate(local) || isPrivate(relative(this.root, target).split(sep).join('/'))) {
      throw new FileProblem(`"${path}" is private, so it can't be opened or changed.`)
    }
    return local
  }

  /** The text of a file, or null if there isn't one. */
  async read(local: string): Promise<string | null> {
    const path = join(this.root, local)
    try {
      const info = await stat(path)
      if (!info.isFile()) throw new FileProblem(`"${local}" is a folder, not a file.`)
      if (info.size > MAX_BYTES) throw new FileProblem(`"${local}" is too big to open (over 1 MB).`)
      // Strict decoding, so a file can't be damaged by reading it wrongly and saving it back.
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(path))
      if (text.includes('\0')) throw new TypeError()
      return text
    } catch (error) {
      if (isMissing(error)) return null
      if (error instanceof TypeError) throw new FileProblem(`"${local}" isn't a plain text file.`)
      throw error
    }
  }

  /** Every file worth showing an AI, skipping private ones and anything .gitignore excludes. */
  async walk(): Promise<{ paths: string[]; complete: boolean }> {
    const paths: string[] = []
    let complete = true
    const visit = async (local: string, rules: { base: string; ignore: Ignore }[]): Promise<void> => {
      const entries = await readdir(join(this.root, local), { withFileTypes: true }).catch(() => [])
      if (entries.some((entry) => entry.name === '.gitignore' && entry.isFile())) {
        const text = await readFile(join(this.root, local, '.gitignore'), 'utf8').catch(() => '')
        rules = [...rules, { base: local, ignore: ignore().add(text) }]
      }
      for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
        const path = local ? `${local}/${entry.name}` : entry.name
        const folder = entry.isDirectory()
        if (isPrivate(path) || (folder && SKIPPED_FOLDERS.has(entry.name))) continue
        const ignored = rules.some(({ base, ignore: rule }) => rule.ignores((base ? path.slice(base.length + 1) : path) + (folder ? '/' : '')))
        if (ignored) continue
        if (paths.length >= MAX_FILES) {
          complete = false
          return
        }
        // Links are left out: they could lead outside the folder or loop forever.
        if (folder) await visit(path, rules)
        else if (entry.isFile()) paths.push(path)
      }
    }
    await visit('', [])
    return { paths, complete }
  }

  /**
   * Replaces `from` with `to` in each file, where null means "no file". Checks everything
   * first, so if any file isn't as expected, none are touched.
   */
  async replace(edits: { path: string; from: string | null; to: string | null }[]): Promise<void> {
    const unexpected: string[] = []
    for (const { path, from } of edits) {
      if ((await this.locate(path)) !== path || (await this.read(path)) !== from) unexpected.push(path)
    }
    if (unexpected.length > 0) {
      throw new Error(`Nothing was changed, because these files were edited in the meantime: ${unexpected.join(', ')}.`)
    }
    const finished: typeof edits = []
    try {
      for (const edit of edits) {
        finished.push(edit)
        await this.put(edit.path, edit.from, edit.to)
      }
    } catch (error) {
      // If the last file had just been created by someone else, it isn't ours to remove.
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') finished.pop()
      const stuck: string[] = []
      for (const { path, from, to } of finished.toReversed()) await this.put(path, to, from).catch(() => stuck.push(path))
      const outcome = stuck.length > 0 ? `Check these files, which couldn’t be put back: ${stuck.join(', ')}.` : 'Everything was put back as it was.'
      throw new Error(`The files couldn’t be saved. ${outcome} (${error instanceof Error ? error.message : String(error)})`)
    }
  }

  private async put(path: string, from: string | null, to: string | null): Promise<void> {
    const target = join(this.root, path)
    if (to === null) return rm(target, { force: true })
    if (from === null) await mkdir(dirname(target), { recursive: true })
    // New files must not exist yet ("wx"). Existing ones are written in place, which keeps their permissions.
    await writeFile(target, to, { flag: from === null ? 'wx' : 'w' })
  }
}
