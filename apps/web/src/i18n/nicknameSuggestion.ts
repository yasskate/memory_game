import { validateNickname } from '@memory-game/game'
import { animalsOf, nicknameWords } from './nicknameWords'
import type { Language } from './translations'

export interface SuggestionOptions {
  /** Returns a number in [0, 1), like `Math.random`. Injectable for tests. */
  random?: () => number
  /** Attempts before giving up and returning the fallback. Bounded so it can never loop forever. */
  maxAttempts?: number
  /** Extra acceptance check (for example a reserved word); defaults to `validateNickname`. */
  accept?: (nickname: string) => boolean
}

const DEFAULT_MAX_ATTEMPTS = 10

const pick = <T>(items: readonly T[], random: () => number): T =>
  items[Math.min(items.length - 1, Math.floor(random() * items.length))]

/** Builds one candidate: animal + adjective + two digits, in the language's own order. */
export function buildSuggestion(language: Language, random: () => number = Math.random): string {
  const words = nicknameWords[language]
  const animal = pick(animalsOf(language), random)
  const adjective = pick(words.adjectives, random)
  const number = String(Math.min(99, Math.floor(random() * 100))).padStart(2, '0')
  return words.adjectiveFirst ? `${adjective}${animal}${number}` : `${animal}${adjective}${number}`
}

/** A nickname suggestion that passes validation; falls back to a fixed valid nickname after `maxAttempts`. */
export function generateSuggestion(language: Language, options: SuggestionOptions = {}): string {
  const { random = Math.random, maxAttempts = DEFAULT_MAX_ATTEMPTS, accept = value => validateNickname(value).ok } = options
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const candidate = buildSuggestion(language, random)
    if (accept(candidate)) return candidate
  }
  return nicknameWords[language].fallback
}
