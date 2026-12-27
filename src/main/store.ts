import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { z } from 'zod'
import {
  ConversationSchema, DEFAULT_SETTINGS, isActive, SettingsSchema,
  type Conversation, type ConversationSummary, type SearchResult, type Settings
} from '@shared/types'
import type { NewFile } from './files/attachments'

/** Writes to a temporary file first, so a crash can't leave a half-written one. */
export async function writeJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${crypto.randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 })
  // Windows refuses for a moment if something else, such as an antivirus scan, has the file open.
  for (let tries = 1; ; tries++) {
    try {
      return await rename(temporary, path)
    } catch (error) {
      const isBusy = ['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')
      if (!isBusy || tries === 6) {
        await rm(temporary, { force: true })
        throw error
      }
      await setTimeout(tries * 30)
    }
  }
}

export async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    if (error instanceof SyntaxError) return null
    throw error
  }
}

/** Settings and conversations, kept as plain JSON files in the app's data folder. */
export class Store {
  settings: Settings = DEFAULT_SETTINGS
  private readonly settingsPath: string
  private readonly conversationsPath: string
  /** Holds a folder for each conversation with attached files. */
  private readonly attachmentsPath: string
  /** Settings are saved one at a time, so quick changes can't land on disk out of order. */
  private saving: Promise<void> = Promise.resolve()

  constructor(root: string) {
    this.settingsPath = join(root, 'settings.json')
    this.conversationsPath = join(root, 'conversations')
    this.attachmentsPath = join(root, 'attachments')
  }

  async load(): Promise<void> {
    await mkdir(this.conversationsPath, { recursive: true })
    const raw = await readJson(this.settingsPath)
    if (raw === undefined) return
    const parsed = SettingsSchema.safeParse(raw)
    if (parsed.success) this.settings = parsed.data
    // Keep an unreadable file aside instead of overwriting it with defaults.
    else await rename(this.settingsPath, `${this.settingsPath}.unreadable`)
  }

  async saveSettings(settings: Settings): Promise<Settings> {
    this.settings = settings
    const write = this.saving.then(() => writeJson(this.settingsPath, settings))
    this.saving = write.catch(() => {})
    await write
    return settings
  }

  async listConversations(): Promise<ConversationSummary[]> {
    return (await this.readAll()).map(({ id, title, updatedAt }) => ({ id, title, updatedAt }))
  }

  /** Finds conversations with `query` in their title, messages or answers, newest first. */
  async searchConversations(query: string): Promise<SearchResult[]> {
    return (await this.readAll()).flatMap(({ id, title, updatedAt, turns }) => {
      const texts = [title, ...turns.flatMap((turn) => [turn.prompt, turn.answer, ...turn.attachments.map((file) => file.name)])]
      const found = texts.map((text) => excerpt(text, query)).findIndex((text) => text !== null)
      if (found === -1) return []
      return [{ id, title, updatedAt, excerpt: found === 0 ? '' : excerpt(texts[found]!, query)! }]
    })
  }

  async getConversation(id: string): Promise<Conversation> {
    const conversation = await this.read(this.pathFor(id))
    if (!conversation) throw new Error('That conversation could not be opened.')
    return conversation
  }

  async saveConversation(conversation: Conversation): Promise<void> {
    await writeJson(this.pathFor(conversation.id), conversation)
  }

  async deleteConversation(id: string): Promise<void> {
    await rm(this.pathFor(id), { force: true })
    await rm(this.attachmentsFor(id), { recursive: true, force: true })
  }

  async saveAttachments(conversationId: string, files: NewFile[]): Promise<void> {
    if (files.length === 0) return
    const folder = this.attachmentsFor(conversationId)
    await mkdir(folder, { recursive: true })
    await Promise.all(files.map(({ attachment, data }) => writeFile(join(folder, z.uuid().parse(attachment.id)), data, { mode: 0o600 })))
  }

  /** The contents of an attached file, or null if it's gone. */
  async readAttachment(conversationId: string, id: string): Promise<Uint8Array | null> {
    return readFile(join(this.attachmentsFor(conversationId), z.uuid().parse(id))).catch(() => null)
  }

  /** Deletes attached files that no message uses any more. */
  async tidyAttachments({ id, turns }: Conversation): Promise<void> {
    const folder = this.attachmentsFor(id)
    const used = new Set(turns.flatMap((turn) => turn.attachments.map((file) => file.id)))
    const names = await readdir(folder).catch(() => [])
    await Promise.all(names.filter((name) => !used.has(name)).map((name) => rm(join(folder, name), { force: true })))
  }

  /** Ids become file names, so only accept the UUIDs this app creates. */
  private pathFor(id: string): string {
    return join(this.conversationsPath, `${z.uuid().parse(id)}.json`)
  }

  private attachmentsFor(conversationId: string): string {
    return join(this.attachmentsPath, z.uuid().parse(conversationId))
  }

  /** Every conversation that can be opened, newest first. */
  private async readAll(): Promise<Conversation[]> {
    const names = (await readdir(this.conversationsPath)).filter((name) => name.endsWith('.json'))
    const all = await Promise.all(names.map((name) => this.read(join(this.conversationsPath, name))))
    return all.filter((conversation) => conversation !== null).toSorted((a, b) => b.updatedAt - a.updatedAt)
  }

  private async read(path: string): Promise<Conversation | null> {
    const parsed = ConversationSchema.safeParse(await readJson(path))
    if (!parsed.success) return null
    // A turn still marked active on disk was cut off when the app closed.
    const turns = parsed.data.turns.map((turn) => (isActive(turn) ? { ...turn, status: 'stopped' as const } : turn))
    return { ...parsed.data, turns }
  }
}

/** The part of `text` around the first match, on one line. Null if there's no match. */
function excerpt(text: string, query: string): string | null {
  const flat = text.replace(/\s+/g, ' ')
  const at = flat.toLowerCase().indexOf(query.trim().replace(/\s+/g, ' ').toLowerCase())
  if (at === -1) return null
  const start = at < 24 ? 0 : flat.indexOf(' ', at - 24) + 1 || at
  return `${start > 0 ? '…' : ''}${flat.slice(Math.min(start, at), at + 90)}`
}
