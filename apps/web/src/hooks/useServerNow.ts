import { useEffect, useReducer } from 'react'

/** Current time on the server clock, re-read every second while `active`. Deadlines are absolute server dates. */
export function useServerNow(clockSkewMs: number, active: boolean) {
  const [, tick] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (!active) return
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [active])
  return Date.now() + clockSkewMs
}
