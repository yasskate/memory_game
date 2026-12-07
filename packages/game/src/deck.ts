import { CARD_FACE_IDS } from './cards'
import type { GameCard } from './types'

type Random = () => number

export const shuffle = <T,>(items: readonly T[], random: Random = Math.random): T[] => {
  const shuffled = [...items]

  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const randomIndex = Math.floor(random() * (index + 1))
    ;[shuffled[index], shuffled[randomIndex]] = [shuffled[randomIndex], shuffled[index]]
  }

  return shuffled
}

/** Picks `pairCount` random faces and returns two shuffled cards for each. */
export const createDeck = (
  pairCount: number,
  faceIds: readonly number[] = CARD_FACE_IDS,
  random: Random = Math.random,
): GameCard[] => {
  if (!Number.isInteger(pairCount) || pairCount < 1 || pairCount > faceIds.length) {
    throw new RangeError(`pairCount must be an integer between 1 and ${faceIds.length}, received ${pairCount}`)
  }

  const chosenFaces = shuffle(faceIds, random).slice(0, pairCount)
  const cards = chosenFaces.flatMap(pairId =>
    [0, 1].map(copy => ({
      id: `card-${pairId}-${copy}`,
      pairId,
      isFaceUp: false,
      isMatched: false,
    })),
  )

  return shuffle(cards, random)
}
