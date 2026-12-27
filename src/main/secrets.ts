import { join } from 'node:path'
import { safeStorage } from 'electron'
import { z } from 'zod'
import { readJson, writeJson } from './store'

/**
 * API keys, encrypted with a key held by the system's keychain. If the system has no
 * secure storage, keys stay in memory and are never written to disk.
 */
export class Secrets {
  isPersistent = false
  private readonly path: string
  private readonly memory = new Map<string, string>()
  private encrypted: Record<string, string> = {}

  constructor(root: string) {
    this.path = join(root, 'keys.json')
  }

  async load(): Promise<void> {
    this.isPersistent =
      (await safeStorage.isAsyncEncryptionAvailable()) &&
      // On Linux, "basic_text" means a hard-coded password, which protects nothing.
      !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
    const saved = z.record(z.string(), z.string()).safeParse(await readJson(this.path))
    if (saved.success) this.encrypted = saved.data
  }

  async get(connectionId: string): Promise<string> {
    const cached = this.memory.get(connectionId)
    if (cached !== undefined) return cached
    const stored = this.encrypted[connectionId]
    if (!stored || !this.isPersistent) return ''
    try {
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(stored, 'base64'))
      this.memory.set(connectionId, result)
      return result
    } catch {
      return '' // The keychain changed. The provider will ask for the key again.
    }
  }

  async set(connectionId: string, key: string): Promise<void> {
    this.memory.set(connectionId, key)
    if (!this.isPersistent) return
    this.encrypted[connectionId] = (await safeStorage.encryptStringAsync(key)).toString('base64')
    await writeJson(this.path, this.encrypted)
  }

  async remove(connectionId: string): Promise<void> {
    this.memory.delete(connectionId)
    if (!(connectionId in this.encrypted)) return
    delete this.encrypted[connectionId]
    await writeJson(this.path, this.encrypted)
  }
}
