import { useLayoutEffect, useReducer, useRef, type ReactNode, type RefObject } from 'react'

/** The system setting for people who get dizzy from movement, or just don't like it. */
export const isCalm = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches

/** Moves an element once. The curves are named in styles.css. */
export function animate(element: Element, frames: Keyframe[], duration: number, curve: 'spring' | 'settle' = 'settle'): void {
  if (isCalm()) return
  element.animate(frames, { duration, easing: getComputedStyle(element).getPropertyValue(`--${curve}`) || 'ease-out' })
}

/**
 * Keeps something on screen until its closing animation ends. styles.css says how it closes, under
 * `[data-leaving]`. Opening it again partway through turns it around from where it is.
 */
export function Presence({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const last = useRef<ReactNode>(null)
  const [, refresh] = useReducer((n: number) => n + 1, 0)
  const showing = Boolean(children)
  if (showing) last.current = children

  useLayoutEffect(() => {
    if (showing || !box.current) return
    let current = true
    const closing = box.current.getAnimations({ subtree: true }).filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
    void Promise.allSettled(closing.map((a) => a.finished)).then(() => {
      if (!current) return
      last.current = null
      refresh()
    })
    return () => { current = false }
  }, [showing])

  if (!last.current) return null
  return <div ref={box} className="presence" data-leaving={showing ? undefined : ''} inert={!showing}>{last.current}</div>
}

/** Unfolds its content, and folds it away again. */
export function Reveal({ children }: { children: ReactNode }) {
  return <Presence>{children && <div className="reveal">{children}</div>}</Presence>
}

/** Tells a list where its current item is, so one highlight can slide between them. See `.marked` in styles.css. */
export function useMarker(list: RefObject<HTMLElement | null>, current: string, ...changes: unknown[]): void {
  useLayoutEffect(() => {
    const box = list.current
    if (!box) return
    const place = (): void => {
      const item = box.querySelector<HTMLElement>(current)
      if (!item) {
        delete box.dataset['marked']
        return
      }
      // The first time, there's nowhere to slide from.
      box.dataset['marked'] = box.dataset['marked'] ? 'slides' : 'placed'
      for (const [name, value] of Object.entries({ x: item.offsetLeft, y: item.offsetTop, w: item.offsetWidth, h: item.offsetHeight })) {
        box.style.setProperty(`--mark-${name}`, `${value}px`)
      }
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(box)
    return () => observer.disconnect()
  }, [list, current, ...changes])
}

/** Slides a list's items to their new places when it changes. Items need a `data-id`. */
export function useGlide(list: RefObject<HTMLElement | null>, items: unknown): void {
  const places = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const before = places.current
    places.current = new Map()
    for (const item of list.current?.querySelectorAll<HTMLElement>(':scope > [data-id]') ?? []) {
      const id = item.dataset['id']!
      const from = before.get(id)
      places.current.set(id, item.offsetTop)
      if (from === undefined && before.size > 0) animate(item, [{ opacity: 0, scale: 0.94 }, {}], 450)
      else if (from !== undefined && from !== item.offsetTop) animate(item, [{ translate: `0 ${from - item.offsetTop}px` }, {}], 450)
    }
  }, [list, items])
}

/** Turns the light on the glass towards the pointer. */
export function followLight(): () => void {
  let frame = 0
  let pointer = { x: 0, y: 0 }
  const light = (): void => {
    frame = 0
    const panes = [...document.querySelectorAll<HTMLElement>('.glass')].map((pane) => ({ pane, box: pane.getBoundingClientRect() }))
    for (const { pane, box } of panes) {
      const x = pointer.x - box.left
      const y = pointer.y - box.top
      // Leans towards the pointer from the usual top left, so it never swings right round.
      const reach = Math.max(Math.hypot(box.width, box.height) / 2, 260)
      const lean = (distance: number): number => Math.max(-1, Math.min(1, distance / reach))
      const angle = Math.atan2(0.8 - lean(x - box.width / 2), -(0.8 - lean(y - box.height / 2)))
      pane.style.setProperty('--light', `${angle}rad`)
      pane.style.setProperty('--light-x', `${x}px`)
      pane.style.setProperty('--light-y', `${y}px`)
    }
  }
  const onMove = ({ clientX: x, clientY: y }: PointerEvent): void => {
    pointer = { x, y }
    if (!isCalm()) frame ||= requestAnimationFrame(light)
  }
  window.addEventListener('pointermove', onMove, { passive: true })
  return () => {
    window.removeEventListener('pointermove', onMove)
    cancelAnimationFrame(frame)
  }
}

/** Scrolls smoothly to the end and stays there as more arrives, unless the reader scrolls up. */
export class Follower {
  private following = true
  private top = 0
  private frame = 0

  constructor(private readonly box: HTMLElement) {
    this.top = box.scrollTop
  }

  /** Call when the content changes. `restart` follows again even if the reader had scrolled up. */
  follow({ jump = false, restart = false } = {}): void {
    if (restart) this.following = true
    if (!this.following) return
    if (jump || isCalm()) {
      this.stop()
      this.box.scrollTop = this.box.scrollHeight
      this.top = this.box.scrollTop
    } else if (!this.frame) {
      this.top = this.box.scrollTop
      let last = performance.now()
      const step = (now: number): void => {
        const gap = this.box.scrollHeight - this.box.clientHeight - this.top
        if (Math.abs(gap) < 0.5) {
          this.frame = 0
          return
        }
        this.top += gap * (1 - Math.exp(-Math.max(now - last, 0) / 110))
        last = now
        this.box.scrollTop = this.top
        this.frame = requestAnimationFrame(step)
      }
      this.frame = requestAnimationFrame(step)
    }
  }

  onScroll(): void {
    const { scrollTop, scrollHeight, clientHeight } = this.box
    if (scrollHeight - scrollTop - clientHeight < 80) this.following = true
    else if (scrollTop < this.top - 2) {
      this.following = false
      this.stop()
    }
    if (!this.frame) this.top = scrollTop
  }

  stop(): void {
    cancelAnimationFrame(this.frame)
    this.frame = 0
  }
}
