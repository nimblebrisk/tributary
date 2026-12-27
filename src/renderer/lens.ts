import { useLayoutEffect, useRef, type RefObject } from 'react'

const SVG = 'http://www.w3.org/2000/svg'

export interface LensOptions {
  /** Corner radius in pixels. Should match the element's CSS border-radius. */
  radius: number
  /** Width of the curved rim that bends light. */
  rim: number
  /** How far the rim shifts what's behind it, in pixels. */
  bend: number
  blur: number
}

/**
 * Draws a map telling the filter how far to shift each pixel. The middle of the pane is
 * flat (neutral grey) and the rim curves like the edge of a thick lens.
 */
function drawRim(width: number, height: number, { radius, rim }: LensOptions): string {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  const image = context.createImageData(width, height)
  const r = Math.min(radius, width / 2, height / 2)

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x + 0.5 - width / 2
      const dy = y + 0.5 - height / 2
      // Position relative to the centre of the nearest corner's curve.
      const cx = Math.abs(dx) - (width / 2 - r)
      const cy = Math.abs(dy) - (height / 2 - r)
      const inCorner = cx > 0 && cy > 0
      const reach = inCorner ? Math.hypot(cx, cy) : Math.max(cx, cy)
      const depth = r - reach // distance in from the edge

      let nx = 0
      let ny = 0
      if (depth < rim) {
        const slope = 1 - Math.max(depth, 0) / rim
        const amount = 1 - Math.sqrt(1 - Math.min(slope, 0.999) ** 2)
        if (inCorner) {
          nx = (cx / reach) * Math.sign(dx) * amount
          ny = (cy / reach) * Math.sign(dy) * amount
        } else if (cx > cy) nx = Math.sign(dx) * amount
        else ny = Math.sign(dy) * amount
      }
      const i = (y * width + x) * 4
      image.data[i] = 128 - nx * 127
      image.data[i + 1] = 128 - ny * 127
      image.data[i + 2] = 128
      image.data[i + 3] = 255
    }
  }
  context.putImageData(image, 0, 0)
  return canvas.toDataURL()
}

function element(name: string, attributes: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG, name)
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value))
  return node
}

let host: SVGElement | undefined
let count = 0

/** Makes an element refract whatever is behind it. Relies on Chromium, which Electron always uses. */
export function useLens<T extends HTMLElement>(options: LensOptions): RefObject<T | null> {
  const ref = useRef<T>(null)
  const { radius, rim, bend, blur } = options

  useLayoutEffect(() => {
    const target = ref.current
    if (!target || matchMedia('(prefers-reduced-transparency: reduce)').matches) return

    if (!host) {
      host = element('svg', { width: 0, height: 0, 'aria-hidden': 'true', class: 'lens-host' })
      document.body.append(host)
    }
    const id = `lens-${++count}`
    const area = { x: 0, y: 0 }
    const filter = element('filter', {
      id, ...area, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB'
    })
    const map = element('feImage', { ...area, preserveAspectRatio: 'none', result: 'rim' })
    filter.append(
      element('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: blur, result: 'soft' }),
      map,
      element('feDisplacementMap', { in: 'soft', in2: 'rim', scale: bend * 2, xChannelSelector: 'R', yChannelSelector: 'G', result: 'bent' }),
      element('feColorMatrix', { in: 'bent', type: 'saturate', values: 1.5 })
    )
    host.append(filter)

    let timer: ReturnType<typeof setTimeout> | undefined
    const redraw = (): void => {
      map.setAttribute('href', drawRim(target.offsetWidth, target.offsetHeight, { radius, rim, bend, blur }))
    }
    const resize = (): void => {
      if (target.offsetWidth === 0 || target.offsetHeight === 0) return
      for (const node of [filter, map]) {
        node.setAttribute('width', String(target.offsetWidth))
        node.setAttribute('height', String(target.offsetHeight))
      }
      // The old map stretches to fit while resizing, then a sharp one replaces it.
      clearTimeout(timer)
      if (map.hasAttribute('href')) timer = setTimeout(redraw, 90)
      else redraw()
    }
    resize()
    target.style.backdropFilter = `url(#${id})`
    const observer = new ResizeObserver(resize)
    observer.observe(target)

    return () => {
      observer.disconnect()
      clearTimeout(timer)
      target.style.backdropFilter = ''
      filter.remove()
    }
  }, [radius, rim, bend, blur])

  return ref
}
