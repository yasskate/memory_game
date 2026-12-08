import { CARD_FACE_IDS } from '@memory-game/game'
import { describe, expect, it } from 'vitest'
import { images } from './images'

describe('images', () => {
  it('has exactly one face image for every card face the shared rules can deal', () => {
    const imageIds = Object.keys(images).map(Number).sort((a, b) => a - b)

    expect(imageIds).toEqual([...CARD_FACE_IDS].sort((a, b) => a - b))
  })
})
