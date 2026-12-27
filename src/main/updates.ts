import { z } from 'zod'
import { RELEASES_API, REPOSITORY } from '@shared/brand'
import type { Update } from '@shared/ipc'

const ReleaseSchema = z.object({ tag_name: z.string().regex(/^v\d{1,5}\.\d{1,5}\.\d{1,5}$/) })

const isNewer = (version: string, current: string): boolean => {
  const [a, b] = [version, current].map((v) => v.split(/[.-]/, 3).map(Number)) as [number[], number[]]
  const at = a.findIndex((part, i) => part !== b[i])
  return at >= 0 && a[at]! > (b[at] ?? 0)
}

/**
 * The newest published release, if it's newer than this version. GitHub leaves drafts and test versions
 * out of "latest". Being offline is normal, so any problem just means there's nothing to show.
 */
export async function findUpdate(current: string): Promise<Update | null> {
  try {
    const response = await fetch(RELEASES_API, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'Tributary' }, signal: AbortSignal.timeout(10_000)
    })
    if (!response.ok) return null
    const version = ReleaseSchema.parse(await response.json()).tag_name.slice(1)
    // The address is built here, so a reply can't send people somewhere else.
    return isNewer(version, current) ? { version, url: `${REPOSITORY}/releases/tag/v${version}` } : null
  } catch {
    return null
  }
}
