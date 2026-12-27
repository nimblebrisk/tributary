import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const keychain = vi.hoisted(() => ({
  isAsyncEncryptionAvailable: vi.fn<() => Promise<boolean>>(),
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptStringAsync: async (text: string) => Buffer.from([...text].reverse().join('')),
  decryptStringAsync: async (data: Buffer) => ({ result: [...data.toString()].reverse().join('') })
}))
vi.mock('electron', () => ({ safeStorage: keychain }))
const { Secrets } = await import('../src/main/secrets')

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tributary-secrets-'))
  keychain.isAsyncEncryptionAvailable.mockReset().mockResolvedValue(true)
})
afterEach(() => rm(root, { recursive: true }))

describe('saved keys', () => {
  it('leave the keychain alone until there is a key to save or read', async () => {
    keychain.isAsyncEncryptionAvailable.mockReturnValue(new Promise(() => {})) // The system is still asking.
    const secrets = new Secrets(root)
    await secrets.load()
    expect(await secrets.set('ollama', '')).toBe(true)
    expect(await secrets.get('ollama')).toBe('')
    expect(keychain.isAsyncEncryptionAvailable).not.toHaveBeenCalled()
  })
  it('survive a restart, encrypted', async () => {
    expect(await new Secrets(root).set('a', 'my-key')).toBe(true)
    expect(await readFile(join(root, 'keys.json'), 'utf8')).not.toContain('my-key')
    const again = new Secrets(root)
    await again.load()
    // Several AIs can need their keys at once, but the system should only ask once.
    expect(await Promise.all([again.get('a'), again.get('a')])).toEqual(['my-key', 'my-key'])
    expect(keychain.isAsyncEncryptionAvailable).toHaveBeenCalledTimes(2)
  })
  it('are explained when access is refused, and can be read once it’s allowed', async () => {
    await new Secrets(root).set('a', 'my-key')
    const again = new Secrets(root)
    await again.load()
    keychain.isAsyncEncryptionAvailable.mockResolvedValueOnce(false)
    await expect(again.get('a')).rejects.toMatchObject({ kind: 'auth', message: expect.stringContaining('Allow access') })
    expect(await again.get('a')).toBe('my-key')
  })
  it('never come back once replaced, even if the new one can’t be saved', async () => {
    const secrets = new Secrets(root)
    await secrets.set('a', 'leaked')
    const later = new Secrets(root)
    await later.load()
    keychain.isAsyncEncryptionAvailable.mockResolvedValueOnce(false)
    expect(await later.set('a', 'new')).toBe(false)
    expect(await later.get('a')).toBe('new')
    const again = new Secrets(root)
    await again.load()
    expect(await again.get('a')).toBe('')
  })
  it('stay in memory when they can’t be stored safely', async () => {
    keychain.isAsyncEncryptionAvailable.mockResolvedValue(false)
    const secrets = new Secrets(root)
    expect(await secrets.set('a', 'my-key')).toBe(false)
    expect(await secrets.get('a')).toBe('my-key')
    await expect(readFile(join(root, 'keys.json'))).rejects.toThrow()
  })
})
