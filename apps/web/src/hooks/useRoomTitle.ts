import type { RoomView } from '@memory-game/game'
import { useEffect, useState } from 'react'
import type { TranslationStrings } from '../i18n/translations'
import { setTitleNotice } from '../utils/documentTitle'

const useTabHidden = () => {
  const [hidden, setHidden] = useState(() => document.hidden)
  useEffect(() => {
    const update = () => setHidden(document.hidden)
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  return hidden
}

/**
 * While the tab is hidden, the title says what needs the player, by priority: a pause, an incoming rematch offer,
 * my turn. When that ends (or the tab is visible, or the room goes away) the normal title comes back, but only
 * if the title is still ours. `utils/documentTitle` is the single writer, so a language change keeps the notice.
 */
export function useRoomTitle(room: RoomView | null, strings: TranslationStrings) {
  const hidden = useTabHidden()
  const t = strings.versus
  const title =
    !hidden || !room ? null
    : room.phase === 'paused' ? t.titlePaused
    : room.phase === 'finished' && room.rematch.state === 'offered' && room.rematch.offeredBy !== room.you ? t.titleRematch
    : room.phase === 'playing' && room.turn === room.you ? t.titleYourTurn
    : null
  const normal = strings.documentTitle
  useEffect(() => {
    if (title === null) return
    setTitleNotice(title, normal)
    return () => {
      // Only if the title is still ours: a newer screen may have set its own.
      if (document.title === title) setTitleNotice(null, normal)
    }
  }, [title, normal])
}
