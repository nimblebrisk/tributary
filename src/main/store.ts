import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  ConversationSchema, DEFAULT_SETTINGS, isActive, SettingsSchema,
  type Conversation, type ConversationSummary, type Settings
} from '@shared/types'

/** Writes to a temporary file first, so a crash can't leave a half-written one. */
export async function writeJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${crypto.randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 })
  await rename(temporary, path)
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
  /** Settings are saved one at a time, so quick changes can't land on disk out of order. */
  private saving: Promise<void> = Promise.resolve()

  constructor(root: string) {
    this.settingsPath = join(root, 'settings.json')
    this.conversationsPath = join(root, 'conversations')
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
    const names = (await readdir(this.conversationsPath)).filter((name) => name.endsWith('.json'))
    const all = await Promise.all(names.map((name) => this.read(join(this.conversationsPath, name))))
    return all
      .filter((conversation) => conversation !== null)
      .map(({ id, title, updatedAt }) => ({ id, title, updatedAt }))
      .toSorted((a, b) => b.updatedAt - a.updatedAt)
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
  }

  /** Ids become file names, so only accept the UUIDs this app creates. */
  private pathFor(id: string): string {
    return join(this.conversationsPath, `${z.uuid().parse(id)}.json`)
  }

  private async read(path: string): Promise<Conversation | null> {
    const parsed = ConversationSchema.safeParse(await readJson(path))
    if (!parsed.success) return null
    // A turn still marked active on disk was cut off when the app closed.
    const turns = parsed.data.turns.map((turn) => (isActive(turn) ? { ...turn, status: 'stopped' as const } : turn))
    return { ...parsed.data, turns }
  }
}
