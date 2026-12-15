import { CARD_FACE_IDS, validateNickname } from '@memory-game/game'
import { describe, expect, it } from 'vitest'
import { buildSuggestion, generateSuggestion } from './nicknameSuggestion'
import { animalsOf, nicknameWords } from './nicknameWords'
import type { Language } from './translations'

const languages: Language[] = ['es', 'en']

const sequence = (values: number[]) => {
  let index = 0
  return () => values[index++ % values.length]
}

describe('nickname suggestions', () => {
  it('derives one distinct animal per card face from the card names, in both languages', () => {
    for (const language of languages) {
      expect(animalsOf(language)).toHaveLength(CARD_FACE_IDS.length)
      expect(new Set(animalsOf(language)).size).toBe(CARD_FACE_IDS.length)
      expect(nicknameWords[language].adjectives).toHaveLength(20)
    }
    expect(animalsOf('es')).toContain('OsoPolar')
    expect(animalsOf('en')).toContain('PolarBear')
  })

  it('uses Spanish adjectives without grammatical gender (none ends in -o or -a)', () => {
    for (const adjective of nicknameWords.es.adjectives) expect(adjective).not.toMatch(/[oa]$/i)
  })

  it('uses each language order with a two-digit number', () => {
    const first = sequence([0.2, 0, 0.42])
    expect(buildSuggestion('es', first)).toBe('ZorroVeloz42')
    expect(buildSuggestion('en', sequence([0.2, 0, 0.42]))).toBe('SwiftFox42')
    expect(buildSuggestion('en', sequence([0.2, 0, 0.05]))).toBe('SwiftFox05')
  })

  it('every possible combination (all numbers included) is a valid nickname', () => {
    for (const language of languages) {
      const { adjectives, adjectiveFirst, fallback } = nicknameWords[language]
      const animals = animalsOf(language)
      expect(validateNickname(fallback).ok).toBe(true)
      for (const animal of animals) {
        for (const adjective of adjectives) {
          for (let n = 0; n < 100; n += 1) {
            const number = String(n).padStart(2, '0')
            const nickname = adjectiveFirst ? `${adjective}${animal}${number}` : `${animal}${adjective}${number}`
            const result = validateNickname(nickname)
            expect(result, nickname).toEqual({ ok: true, nickname })
          }
        }
      }
    }
  })

  it('regenerates different suggestions with different random values', () => {
    const a = generateSuggestion('es', { random: sequence([0.1, 0.2, 0.3]) })
    const b = generateSuggestion('es', { random: sequence([0.6, 0.7, 0.8]) })
    expect(a).not.toBe(b)
  })

  it('retries a rejected suggestion and then returns the fallback without looping forever', () => {
    let calls = 0
    const rejectFirst = generateSuggestion('en', { accept: () => ++calls > 2, random: sequence([0.1, 0.2, 0.3]) })
    expect(calls).toBe(3)
    expect(validateNickname(rejectFirst).ok).toBe(true)

    let attempts = 0
    const fallback = generateSuggestion('es', { accept: () => (attempts++, false), maxAttempts: 4 })
    expect(attempts).toBe(4)
    expect(fallback).toBe(nicknameWords.es.fallback)
  })
})
