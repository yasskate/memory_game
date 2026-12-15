/** Formats whole elapsed seconds as `m:ss`; minutes are unbounded and fractions are floored. */
export const formatElapsed = (seconds: number): string => {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  const minutes = Math.floor(total / 60)
  return `${minutes}:${String(total % 60).padStart(2, '0')}`
}
