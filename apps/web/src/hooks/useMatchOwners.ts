import type { RoomView } from '@memory-game/game'
import { useRef } from 'react'

interface Tracked {
  matchId: string
  version: number
  /** Card index -> seat of whoever found it. A pair found while this client was not watching has no owner. */
  owners: Map<number, number>
  matched: Set<number>
  pairs: number[] | null
}

/**
 * `RoomView` says which cards are matched, not who matched them. The finder is the player whose `pairs`
 * grew in the same view; it is kept for the rest of the match. Idempotent per `version`, so a re-render
 * (or a Strict Mode double render) does not change the result.
 */
export function useMatchOwners(room: RoomView | null): ReadonlyMap<number, number> {
  const ref = useRef<Tracked | null>(null)
  if (!room) return new Map()
  let tracked: Tracked = ref.current?.matchId === room.matchId ? ref.current : { matchId: room.matchId, version: -1, owners: new Map(), matched: new Set(), pairs: null }
  if (tracked.version !== room.version) {
    const pairs = room.players.map(player => player.pairs)
    const fresh = room.board.flatMap((card, index) => (card.state === 'matched' && !tracked.matched.has(index) ? [index] : []))
    const growers = room.players.filter((player, i) => player.pairs > (tracked.pairs?.[i] ?? 0))
    // The first view has no earlier counts: it is unambiguous only when one player has every pair.
    const finder = growers.length === 1 ? growers[0]!.seat : null
    const owners = new Map(tracked.owners)
    if (finder !== null) for (const index of fresh) owners.set(index, finder)
    tracked = { matchId: room.matchId, version: room.version, owners, matched: new Set([...tracked.matched, ...fresh]), pairs }
    ref.current = tracked
  }
  return tracked.owners
}
