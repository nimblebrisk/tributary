import { useEffect, useState } from 'react'

/** When each wait began, so closing and reopening a conversation doesn't start the count again. */
const began = new Map<string, number>()

/** How long something has been going, once that's long enough to wonder about. `of` identifies the wait. */
export function Elapsed({ of }: { of: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!began.has(of)) began.set(of, Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [of])
  const seconds = Math.floor((now - (began.get(of) ?? now)) / 1000)
  if (seconds < 15) return null
  return <span className="elapsed" aria-hidden="true">, {seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`}</span>
}
