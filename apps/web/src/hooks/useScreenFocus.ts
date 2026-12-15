import { useEffect, useRef } from 'react'

/** Moves focus to a screen's heading when it appears (and whenever `when` changes) so keyboard and screen-reader users land on the new content. */
export function useScreenFocus<T extends HTMLElement = HTMLHeadingElement>(when: unknown = true, enabled = true) {
  const ref = useRef<T>(null)
  useEffect(() => {
    if (enabled && when) ref.current?.focus()
  }, [when, enabled])
  return ref
}
