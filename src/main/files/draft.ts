import { applyPatch, createPatch } from 'diff'
import type { FileChange } from '@shared/types'
import { FileProblem, Folder } from './folder'

const MAX_READ = 40_000
const MAX_MATCHES = 80
const MAX_LISTED = 400

interface Entry {
  before: string | null
  versions: { by: string; text: string }[]
}

/**
 * A working copy the AIs edit during a turn. Nothing reaches the disk until the user applies
 * it. Every change records which task made it, so a task that fails can be taken back out.
 */
export class Draft {
  private readonly entries = new Map<string, Entry>()
  /** The version of each file a task has seen in full, needed before it may overwrite one. */
  private readonly seen = new Map<string, string>()

  constructor(readonly folder: Folder, earlier: FileChange[] = []) {
    for (const { path, before, after } of earlier) this.entries.set(path, { before, versions: [{ by: 'earlier', text: after }] })
  }

  changes(): FileChange[] {
    return [...this.entries]
      .map(([path, { before, versions }]) => ({ path, before, after: versions.at(-1)!.text }))
      .filter(({ before, after }) => before !== after)
      .toSorted((a, b) => a.path.localeCompare(b.path))
  }

  changedBy(task: string): string[] {
    return [...this.entries].filter(([, entry]) => entry.versions.some((version) => version.by === task)).map(([path]) => path)
  }

  /**
   * What these tasks changed, leaving out everyone else's edits. If someone else edited a file
   * in between, it appears once for each stretch.
   */
  changesBy(...tasks: string[]): FileChange[] {
    const found: FileChange[] = []
    for (const [path, { before, versions }] of this.entries) {
      let previous = before
      let current: FileChange | null = null
      for (const { by, text } of versions) {
        if (!tasks.includes(by)) current = null
        else if (current) current.after = text
        else found.push((current = { path, before: previous, after: text }))
        previous = text
      }
    }
    return found.filter(({ before, after }) => before !== after)
  }

  /** Takes back a task's edits, except where another task has since built on them. */
  rollback(task: string): void {
    for (const [path, entry] of this.entries) {
      while (entry.versions.at(-1)?.by === task) entry.versions.pop()
      if (entry.versions.length === 0) this.entries.delete(path)
    }
    for (const key of this.seen.keys()) if (key.startsWith(`${task}\n`)) this.seen.delete(key)
  }

  async paths(): Promise<{ paths: string[]; complete: boolean }> {
    const { paths, complete } = await this.folder.walk()
    return { paths: [...new Set([...paths, ...this.entries.keys()])].toSorted(), complete }
  }

  async list(within: string): Promise<string> {
    const base = await this.folder.locate(within || '.')
    const all = await this.paths()
    const found = all.paths.filter((path) => base === '' || path === base || path.startsWith(`${base}/`))
    if (found.length === 0) return base ? `There are no files in "${within}".` : 'The folder is empty.'
    const shown = found.slice(0, MAX_LISTED).join('\n')
    if (found.length > MAX_LISTED) return `${shown}\n[${found.length - MAX_LISTED} more not shown. List a subfolder to see them.]`
    return all.complete ? shown : `${shown}\n[The folder is very large, so some files aren't listed.]`
  }

  async read(path: string, fromLine: number, task: string): Promise<string> {
    const { local, text } = await this.open(path)
    if (text === null) throw new FileProblem(`There is no file "${path}". Use list_files to see what there is.`)
    const lines = plain(text).split('\n')
    const start = Math.min(Math.max(fromLine, 1), lines.length)
    let end = start - 1
    let size = 0
    while (end < lines.length && (end < start || size + lines[end]!.length < MAX_READ)) size += lines[end++]!.length + 1
    if (start === 1 && end === lines.length) this.seen.set(`${task}\n${local}`, text)
    const more = end < lines.length ? `\n[Continues. Read again from line ${end + 1} for more.]` : ''
    return `${local}, lines ${start} to ${end} of ${lines.length}:\n${lines.slice(start - 1, end).join('\n')}${more}`
  }

  async search(query: string): Promise<string> {
    if (!query.trim()) throw new FileProblem('Say what to search for.')
    const wanted = query.toLowerCase()
    const matches: string[] = []
    for (const path of (await this.paths()).paths) {
      const text = this.unsaved(path) ?? (await this.folder.read(path).catch(() => null))
      if (!text?.toLowerCase().includes(wanted)) continue
      for (const [index, line] of plain(text).split('\n').entries()) {
        if (!line.toLowerCase().includes(wanted)) continue
        if (matches.length === MAX_MATCHES) return `${matches.join('\n')}\n[More matches not shown. Search for something more specific.]`
        matches.push(`${path}:${index + 1}: ${line.trim().slice(0, 200)}`)
      }
    }
    return matches.length > 0 ? matches.join('\n') : `Nothing contains "${query}".`
  }

  async edit(path: string, oldText: string, newText: string, task: string): Promise<string> {
    const { local, text } = await this.open(path)
    if (text === null) throw new FileProblem(`There is no file "${path}". Use write_file to create it.`)
    const wanted = plain(oldText)
    const parts = wanted === '' ? [] : plain(text).split(wanted)
    if (parts.length < 2) throw new FileProblem(`old_text wasn't found in "${path}". Read the file and copy the text exactly.`)
    if (parts.length > 2) throw new FileProblem(`old_text appears ${parts.length - 1} times in "${path}". Include more of the lines around it.`)
    this.save(local, text, matchEndings(text, parts.join(plain(newText))), task)
    return `Edited ${local}.`
  }

  async write(path: string, content: string, task: string): Promise<string> {
    const { local, text } = await this.open(path)
    if (local === '') throw new FileProblem('Give the file a name.')
    if (text !== null && this.seen.get(`${task}\n${local}`) !== text) {
      throw new FileProblem(`"${path}" already exists. Read all of it first, or use edit_file to change part of it.`)
    }
    this.save(local, text, matchEndings(text, plain(content)), task)
    return `${text === null ? 'Created' : 'Rewrote'} ${local}.`
  }

  /**
   * Takes in a file that was edited elsewhere, starting from `base`. If another task has
   * changed it since, both sets of edits are kept, unless they touch the same lines.
   */
  async adopt(path: string, base: string | null, next: string, task: string): Promise<void> {
    const { local, text } = await this.open(path)
    if (local !== path) throw new FileProblem(`"${path}" is a link.`)
    if (text === next) return
    const merged = text === base ? next : text !== null && base !== null && applyPatch(text, createPatch(path, base, next))
    if (merged === false) throw new FileProblem(`"${path}" was changed in two places at once.`)
    this.save(local, text, merged, task)
  }

  /** The drafted text of a file, or undefined if nobody has changed it. */
  unsaved(local: string): string | undefined {
    return this.entries.get(local)?.versions.at(-1)?.text
  }

  private async open(path: string): Promise<{ local: string; text: string | null }> {
    const local = await this.folder.locate(path)
    return { local, text: this.unsaved(local) ?? (await this.folder.read(local)) }
  }

  private save(local: string, previous: string | null, text: string, task: string): void {
    const entry = this.entries.get(local) ?? { before: previous, versions: [] }
    entry.versions.push({ by: task, text })
    this.entries.set(local, entry)
    this.seen.set(`${task}\n${local}`, text)
  }
}

/** Keeps Windows line endings in files that use them. */
const matchEndings = (previous: string | null, next: string): string => (previous?.includes('\r\n') ? next.replaceAll('\n', '\r\n') : next)

const plain = (text: string): string => text.replaceAll('\r\n', '\n')
