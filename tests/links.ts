import { symlink } from 'node:fs/promises'

/** Makes a link to a folder. Windows lets everyone make this kind, called a junction. Elsewhere it's an ordinary link. */
export const linkFolder = (target: string, path: string): Promise<void> => symlink(target, path, 'junction')

/** Makes a link to a file, or returns false if Windows doesn't allow this account to. */
export async function linkFile(target: string, path: string): Promise<boolean> {
  try {
    await symlink(target, path, 'file')
    return true
  } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return false
    throw error
  }
}
