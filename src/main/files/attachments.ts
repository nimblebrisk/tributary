import type { Attachment } from '@shared/types'
import type { ImageFile } from '../providers/types'

/** About 4.7 MB once encoded, which is under every provider's limit. The window shrinks images well below this. */
const MAX_IMAGE = 3_500_000
const MAX_TEXT = 400_000
export const MAX_ATTACHMENTS = 10
/** How many files can wait to be sent, over all unsent messages. */
const MAX_WAITING = 40

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG = [0xff, 0xd8, 0xff]
const startsWith = (data: Uint8Array, bytes: number[]): boolean => bytes.every((byte, i) => data[i] === byte)

export interface NewFile { attachment: Attachment; data: Uint8Array }
/** What a stored attachment holds, ready to give to an AI. */
export type AttachedFile = { name: string } & ({ image: ImageFile } | { text: string })

/** Files added to a message that hasn't been sent yet. */
export class WaitingFiles {
  private readonly files = new Map<string, NewFile>()

  add(name: string, data: Uint8Array): Attachment {
    const attachment: Attachment = { id: crypto.randomUUID(), name: name.replace(/[\0-\x1f]/g, ' ').trim() || 'Untitled', kind: kindOf(name, data) }
    this.files.set(attachment.id, { attachment, data })
    for (const id of [...this.files.keys()].slice(0, -MAX_WAITING)) this.files.delete(id)
    return attachment
  }

  get(ids: string[]): NewFile[] {
    return ids.map((id) => {
      const file = this.files.get(id)
      if (!file) throw new Error('One of those files is no longer attached. Add it again.')
      return file
    })
  }

  forget(ids: string[]): void {
    for (const id of ids) this.files.delete(id)
  }
}

function kindOf(name: string, data: Uint8Array): Attachment['kind'] {
  if (startsWith(data, PNG) || startsWith(data, JPEG)) {
    if (data.length > MAX_IMAGE) throw new Error(`“${name}” is too big to attach.`)
    return 'image'
  }
  if (decode(data) === null) throw new Error(`“${name}” can’t be attached. Only images and text files can.`)
  if (data.length > MAX_TEXT) throw new Error(`“${name}” is too long to attach (over ${MAX_TEXT / 1000} KB of text).`)
  return 'text'
}

/** The text of a file, or null if it isn't text. */
function decode(data: Uint8Array): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
    return text.includes('\0') ? null : text
  } catch {
    return null
  }
}

export function openAttachment({ name, kind }: Attachment, data: Uint8Array): AttachedFile {
  if (kind === 'text') return { name, text: decode(data) ?? '' }
  const type = startsWith(data, PNG) ? 'image/png' : 'image/jpeg'
  return { name, image: { name, type, data: Buffer.from(data).toString('base64') } }
}
