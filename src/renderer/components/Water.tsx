import { memo } from 'react'

/** Current lines, like a river seen from above. They give the glass something visible to bend. */
const CURRENTS = Array.from({ length: 26 }, (_, i) => {
  const y = -80 + i * 44
  const sway = 46 + 26 * Math.sin(i * 0.55)
  const drift = 30 * Math.cos(i * 0.4)
  return `M-60 ${y + drift} C 220 ${y - sway}, 420 ${y + sway * 1.4}, 720 ${y + drift * 0.4} S 1240 ${y - sway * 1.2}, 1700 ${y + sway * 0.6}`
})

/** The backdrop. It moves only while the team is working, so an idle window costs nothing to draw. */
export const Water = memo(function Water({ flowing }: { flowing: boolean }) {
  return (
    <div className="water" data-flowing={flowing} aria-hidden="true">
      <i className="pool one" />
      <i className="pool two" />
      <i className="pool three" />
      <i className="pool four" />
      <svg className="currents" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">
        {CURRENTS.map((d, i) => <path key={i} d={d} />)}
      </svg>
    </div>
  )
})
