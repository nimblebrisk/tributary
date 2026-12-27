import { join } from 'node:path'
import { safeStorage } from 'electron'
import { z } from 'zod'
import { ProviderError } from './providers/types'
import { readJson, writeJson } from './store'

/**
 * API keys, encrypted with a key held by the system's keychain. If the system has no
 * secure storage, keys stay in memory and are never written to disk.
 *
 * The system may ask the user before it opens the keychain, and wait as long as they take. So it's
 * only used when there's a key to save or read, and never while the app is starting.
 */
export class Secrets {
  private readonly path: string
  private readonly memory = new Map<string, string>()
  private encrypted: Record<string, string> = {}
  private opening: Promise<boolean> | null = null

  constructor(root: string) {
    this.path = join(root, 'keys.json')
  }

  async load(): Promise<void> {
    const saved = z.record(z.string(), z.string()).safeParse(await readJson(this.path))
    if (saved.success) this.encrypted = saved.data
  }

  /** An empty string if this connection has no key. */
  async get(connectionId: string): Promise<string> {
    const cached = this.memory.get(connectionId)
    if (cached !== undefined) return cached
    const stored = this.encrypted[connectionId]
    if (!stored) return ''
    try {
      if (!(await this.openKeychain())) throw new Error('No access to the keychain.')
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(stored, 'base64'))
      this.memory.set(connectionId, result)
      return result
    } catch {
      this.opening = null
      throw new ProviderError('auth', 'Your saved key couldn’t be read. Restart Tributary and allow access if your system asks, or enter the key again under Team.')
    }
  }

  /** Resolves to whether the key will still be there after a restart. */
  async set(connectionId: string, key: string): Promise<boolean> {
    if (key === '') {
      await this.remove(connectionId)
      return true
    }
    // First of all, forget the key this replaces. It may have been leaked, so it mustn't come back if this one can't be saved.
    await this.remove(connectionId)
    this.memory.set(connectionId, key)
    if (!(await this.openKeychain())) return false
    try {
      this.encrypted[connectionId] = (await safeStorage.encryptStringAsync(key)).toString('base64')
    } catch {
      // macOS only lets on here that the user said no.
      this.opening = null
      return false
    }
    await writeJson(this.path, this.encrypted)
    return true
  }

  async remove(connectionId: string): Promise<void> {
    this.memory.delete(connectionId)
    if (!(connectionId in this.encrypted)) return
    delete this.encrypted[connectionId]
    await writeJson(this.path, this.encrypted)
  }

  /** Requests made while the system is asking share its answer. After a no, it can ask again next time. */
  private openKeychain(): Promise<boolean> {
    // On Linux, "basic_text" means a hard-coded password, which protects nothing.
    const isUnprotected = process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'
    this.opening ??= (isUnprotected ? Promise.resolve(false) : safeStorage.isAsyncEncryptionAvailable()).catch(() => false).then((isOpen) => {
      if (!isOpen) this.opening = null
      return isOpen
    })
    return this.opening
  }
}
