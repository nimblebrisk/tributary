import type { Attachment } from '@shared/types'
import { unwrap } from './state'

/** Longest side of an image, in pixels. Enough for small text in a screenshot, without wasting tokens. */
const MAX_SIDE = 2000
const MAX_IMAGE_BYTES = 3_000_000
/** Anything bigger isn't worth reading in just to turn it away. */
const MAX_FILE_BYTES = 60_000_000

export interface PendingFile extends Attachment {
  /** A local address for the picture, for images. */
  preview: string | null
}

/** Reads a file the user picked, dropped or pasted, and hands it over to be sent with the next message. */
export async function prepareFile(file: File): Promise<PendingFile> {
  if (file.size > MAX_FILE_BYTES) throw new Error(`“${file.name}” is too big to attach.`)
  // An SVG is a picture, but also text that an AI can read exactly.
  const isImage = file.type.startsWith('image/') && file.type !== 'image/svg+xml'
  const content = isImage ? await shrink(file) : file
  // Folders look like files here, but can't be read.
  const data = await content.arrayBuffer().catch(() => {
    throw new Error(`“${file.name}” couldn’t be read. To attach a folder, use the folder button.`)
  })
  const attachment = await unwrap(window.app.addFile(file.name, new Uint8Array(data)))
  return { ...attachment, preview: isImage ? URL.createObjectURL(content) : null }
}

/**
 * Redraws an image at a sensible size, as a PNG or JPEG, which every provider accepts. This also
 * drops hidden details, such as where a photo was taken.
 */
async function shrink(file: File): Promise<Blob> {
  const image = await createImageBitmap(file).catch(() => {
    throw new Error(`“${file.name}” couldn’t be opened as an image.`)
  })
  const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height))
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)))
  const context = canvas.getContext('2d')!
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  image.close()
  if (file.type !== 'image/jpeg') {
    const exact = await canvas.convertToBlob({ type: 'image/png' })
    if (exact.size <= MAX_IMAGE_BYTES) return exact
    // JPEG has no transparency, and would turn it black.
    context.globalCompositeOperation = 'destination-over'
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
  }
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.88 })
}
