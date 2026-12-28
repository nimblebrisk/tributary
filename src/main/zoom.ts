import type { Input, WebContents } from 'electron'

/** Each step is about 10%. The limits are about 70% and 170%; beyond those, the layout stops being usable. */
const STEP = 0.5
const SMALLEST = -2
const LARGEST = 3

/** What a key press does to the zoom level, or null if it isn't a zoom shortcut. */
export function zoomAfter(level: number, { type, key, control, meta, alt }: Pick<Input, 'type' | 'key' | 'control' | 'meta' | 'alt'>, isMac: boolean): number | null {
  if (type !== 'keyDown' || alt || !(isMac ? meta && !control : control && !meta)) return null
  // The built-in shortcut only accepts "+", which needs Shift on many keyboards, so "=" has to work too.
  if (key === '+' || key === '=') return Math.min(level + STEP, LARGEST)
  if (key === '-' || key === '_') return Math.max(level - STEP, SMALLEST)
  if (key === '0') return 0
  return null
}

export function handleZoomKeys(contents: WebContents): void {
  contents.on('before-input-event', (event, input) => {
    const level = zoomAfter(contents.getZoomLevel(), input, process.platform === 'darwin')
    if (level === null) return
    event.preventDefault() // Or the built-in shortcut would zoom a second time.
    contents.setZoomLevel(level)
  })
}
