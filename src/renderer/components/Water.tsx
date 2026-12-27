import { memo, useEffect, useRef, useState } from 'react'
import { isCalm } from '../motion'

/** Current lines, like a river seen from above. They give the glass something visible to bend. */
const CURRENTS = Array.from({ length: 26 }, (_, i) => {
  const y = -80 + i * 44
  const sway = 46 + 26 * Math.sin(i * 0.55)
  const drift = 30 * Math.cos(i * 0.4)
  return `M-60 ${y + drift} C 220 ${y - sway}, 420 ${y + sway * 1.4}, 720 ${y + drift * 0.4} S 1240 ${y - sway * 1.2}, 1700 ${y + sway * 0.6}`
})

/** Speeds the water up, or lets it slow to a stop. */
function changeFlow(water: HTMLElement, flowing: boolean): () => void {
  const moving = water.getAnimations({ subtree: true }).filter((a) => a instanceof CSSAnimation && a.animationName !== 'ripple')
  const from = moving[0]?.playState === 'running' ? moving[0].playbackRate : 0
  const goal = flowing ? 1 : 0
  if (moving.length === 0 || from === goal) return () => {}
  const start = performance.now()
  let frame = 0
  const step = (now: number): void => {
    const done = Math.min(Math.max(now - start, 0) / (flowing ? 1200 : 3500), 1)
    const rate = from + (goal - from) * done * (2 - done)
    for (const animation of moving) {
      if (animation.playState === 'idle') continue // The system setting for less motion was just turned on.
      if (rate < 0.01 && done === 1) animation.pause()
      else {
        animation.playbackRate = Math.max(rate, 0.01)
        if (animation.playState !== 'running') animation.play()
      }
    }
    if (done < 1) frame = requestAnimationFrame(step)
  }
  frame = requestAnimationFrame(step)
  return () => cancelAnimationFrame(frame)
}

/** The backdrop. It moves only while the team is working, so an idle window costs nothing to draw. */
export const Water = memo(function Water({ flowing }: { flowing: boolean }) {
  const water = useRef<HTMLDivElement>(null)
  const [ripples, setRipples] = useState<{ id: number; x: number; y: number }[]>([])
  const wasFlowing = useRef(flowing)

  useEffect(() => changeFlow(water.current!, flowing), [flowing])

  // Sending a message drops a pebble in the water, and so does the finished answer.
  useEffect(() => {
    if (wasFlowing.current === flowing || isCalm()) return
    wasFlowing.current = flowing
    const from = document.querySelector('.send')?.getBoundingClientRect()
    if (from) setRipples((all) => [...all, { id: performance.now(), x: from.x + from.width / 2, y: from.y + from.height / 2 }])
  }, [flowing])

  return (
    <div ref={water} className="water" aria-hidden="true">
      <i className="pool one" />
      <i className="pool two" />
      <i className="pool three" />
      <i className="pool four" />
      <svg className="currents" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">
        {CURRENTS.map((d, i) => <path key={i} d={d} />)}
      </svg>
      {ripples.map(({ id, x, y }) => (
        <span key={id} className="ripples" style={{ left: x, top: y }}>
          <i /><i /><i onAnimationEnd={() => setRipples((all) => all.filter((r) => r.id !== id))} />
        </span>
      ))}
    </div>
  )
})
