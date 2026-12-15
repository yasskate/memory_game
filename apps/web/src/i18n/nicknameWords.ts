import { CARD_FACE_IDS } from '@memory-game/game'
import { translations, type Language } from './translations'

/** Word lists for nickname suggestions (ADR-0009). Every combination must pass `validateNickname` (tested exhaustively). */
export interface NicknameWords {
  /** Adjectives without grammatical gender in Spanish, so they always agree with the animal. */
  adjectives: readonly string[]
  /** Spanish puts the adjective after the animal ("ZorroVeloz42"), English before ("SwiftFox42"). */
  adjectiveFirst: boolean
  /** Valid nickname used when no generated suggestion is accepted. */
  fallback: string
}

/* Animals come from the card names in `translations.ts` (ADR-0013, ADR-0009). The longest animal plus the longest adjective plus two digits must stay within 20 characters. */
export const nicknameWords: Record<Language, NicknameWords> = {
  es: {
    adjectives: [
      'Veloz', 'Feliz', 'Audaz', 'Ágil', 'Fuerte', 'Leal', 'Libre', 'Genial', 'Tenaz', 'Sagaz',
      'Capaz', 'Amable', 'Alegre', 'Hábil', 'Noble', 'Feroz', 'Fiel', 'Grande', 'Dulce', 'Suave',
    ],
    adjectiveFirst: false,
    fallback: 'JugadorMemo',
  },
  en: {
    adjectives: [
      'Swift', 'Clever', 'Brave', 'Wise', 'Happy', 'Curious', 'Calm', 'Bold', 'Agile', 'Smart',
      'Fierce', 'Noble', 'Merry', 'Mighty', 'Sneaky', 'Playful', 'Steady', 'Nimble', 'Great', 'Bright',
    ],
    adjectiveFirst: true,
    fallback: 'PlayerMemo',
  },
}

/** A card name as a nickname word: words capitalized and joined ("Oso polar" becomes "OsoPolar"). */
const toWord = (name: string) =>
  name
    .split(/\s+/)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')

/** One animal per card face, in `CARD_FACE_IDS` order. */
export const animalsOf = (language: Language): string[] =>
  CARD_FACE_IDS.map(id => toWord(translations[language].cardNames[id]))
