import { describe, expect, it } from 'vitest'
import { CARD_FACE_IDS } from './cards'
import { createDeck, shuffle } from './deck'
import { PAIRS_BY_DIFFICULTY } from './difficulty'

describe('createDeck', () => {
  it('has enough card faces for the hardest difficulty', () => {
    expect(CARD_FACE_IDS).toHaveLength(Math.max(...Object.values(PAIRS_BY_DIFFICULTY)))
    expect(new Set(CARD_FACE_IDS)).toHaveLength(CARD_FACE_IDS.length)
  })

  it.each(Object.entries(PAIRS_BY_DIFFICULTY))('creates complete, uniquely identified pairs for %s', (_difficulty, pairCount) => {
    const deck = createDeck(pairCount)
    const counts = new Map<number, number>()

    deck.forEach(card => counts.set(card.pairId, (counts.get(card.pairId) ?? 0) + 1))

    expect(deck).toHaveLength(pairCount * 2)
    expect(new Set(deck.map(card => card.id))).toHaveLength(pairCount * 2)
    expect([...counts.values()]).toEqual(Array(pairCount).fill(2))
    expect(deck.every(card => CARD_FACE_IDS.includes(card.pairId))).toBe(true)
    expect(deck.every(card => !card.isFaceUp && !card.isMatched)).toBe(true)
  })

  it('picks a random subset of animals for smaller decks', () => {
    const firstPairs = createDeck(8, CARD_FACE_IDS, () => 0).map(card => card.pairId)
    const lastPairs = createDeck(8, CARD_FACE_IDS, () => 0.999).map(card => card.pairId)

    expect(new Set(firstPairs)).not.toEqual(new Set(lastPairs))
  })

  it.each([0, 17, 2.5])('rejects an impossible pair count of %s', pairCount => {
    expect(() => createDeck(pairCount)).toThrow(RangeError)
  })

  it('only deals from the faces it is given', () => {
    const deck = createDeck(2, [7, 9])

    expect(new Set(deck.map(card => card.pairId))).toEqual(new Set([7, 9]))
  })

  it('uses Fisher-Yates without mutating the source array', () => {
    const source = [1, 2, 3, 4]
    const shuffled = shuffle(source, () => 0)

    expect(source).toEqual([1, 2, 3, 4])
    expect(shuffled).toEqual([2, 3, 4, 1])
  })
})
