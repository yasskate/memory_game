import { useEffect, useRef, useState } from 'react'
import { toFailure, type Failure } from '../../versus/failureMessage'

interface Options {
  /** Frees the guest's reservation (HTTP). Rejects with the client's failure; `not-found` means it is already gone. */
  releaseReservation?: () => Promise<void>
  /** Goes to the create screen; runs only once the reservation is free and the player is still choosing that. */
  onCreateOwnChallenge?: () => void
  /** The absent challenger's prompt is on screen: the player is choosing between waiting and creating their own. */
  choosing: boolean
}

/**
 * "Crear mi propio reto" for a guest whose absent challenger did not come back: free the reservation, then go on.
 * A release answers later, so it may only navigate if the player has not left, waited or moved on since
 * (`token`); a failure that may have released it anyway (network, timeout, server) makes a later `not-found`
 * count as released (`ambiguous`).
 */
export function useReserveRelease({ releaseReservation, onCreateOwnChallenge, choosing }: Options) {
  const [createFailure, setCreateFailure] = useState<Failure | null>(null)
  const [releasing, setReleasing] = useState(false)
  const token = useRef(0)
  const ambiguous = useRef(false)
  const choosingRef = useRef(false)
  choosingRef.current = choosing
  useEffect(() => () => void (token.current += 1), [])
  useEffect(() => {
    if (!choosing) ambiguous.current = false
  }, [choosing])

  /** Whatever answer is pending no longer counts (the player left or moved on); `forget` also drops the ambiguity. */
  const invalidate = (forget = false) => {
    token.current += 1
    if (forget) ambiguous.current = false
  }

  const createOwn = async () => {
    if (!releaseReservation || !onCreateOwnChallenge) return
    const mine = ++token.current
    setCreateFailure(null)
    setReleasing(true)
    try {
      await releaseReservation()
    } catch (error) {
      const failure = toFailure(error)
      // An earlier answer may have been lost after the server released it: a `not-found` now says it is gone.
      if (!(failure.kind === 'not-found' && ambiguous.current)) {
        if (mine === token.current) {
          // Sticky: a later definitive failure does not make the earlier lost answer less likely to have released it.
          if (['network', 'timeout', 'server'].includes(failure.kind)) ambiguous.current = true
          setReleasing(false)
          setCreateFailure(failure)
        }
        return
      }
    }
    if (mine !== token.current) return
    setReleasing(false)
    ambiguous.current = false
    if (choosingRef.current) onCreateOwnChallenge()
  }

  return { createFailure, releasing, createOwn, invalidate }
}
