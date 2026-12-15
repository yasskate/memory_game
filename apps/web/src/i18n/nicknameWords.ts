import type { Language } from './translations'

/** Word lists for nickname suggestions (ADR-0009). Every combination must pass `validateNickname` (tested exhaustively). */
export interface NicknameWords {
  /** One animal per card face, keyed by `CARD_FACE_IDS` (ADR-0009: the animals are the ones on the cards). */
  animalsById: Readonly<Record<number, string>>
  /** Adjectives without grammatical gender in Spanish, so they always agree with the animal. */
  adjectives: readonly string[]
  /** Spanish puts the adjective after the animal ("ZorroVeloz42"), English before ("SwiftFox42"). */
  adjectiveFirst: boolean
  /** Valid nickname used when no generated suggestion is accepted. */
  fallback: string
}

/*
 * Card faces: 1 caribou, 2 polar bear, 3 ermine, 4 arctic fox, 5 pipit, 6 hummingbird, 7 seal, 8 sandpiper,
 * 9 whale, 10 muskox, 11 wolf, 12 snowy owl, 13 walrus, 14 puffin, 15 salmon, 16 wolverine.
 * The longest animal plus the longest adjective plus two digits must stay within 20 characters.
 */
export const nicknameWords: Record<Language, NicknameWords> = {
  es: {
    animalsById: {
      1: 'Caribú', 2: 'OsoPolar', 3: 'Armiño', 4: 'Zorro', 5: 'Bisbita', 6: 'Colibrí', 7: 'Foca', 8: 'Correlimos',
      9: 'Ballena', 10: 'Almizclero', 11: 'Lobo', 12: 'Búho', 13: 'Morsa', 14: 'Frailecillo', 15: 'Salmón', 16: 'Glotón',
    },
    adjectives: [
      'Veloz', 'Feliz', 'Audaz', 'Ágil', 'Fuerte', 'Leal', 'Libre', 'Genial', 'Tenaz', 'Sagaz',
      'Capaz', 'Amable', 'Alegre', 'Hábil', 'Noble', 'Feroz', 'Fiel', 'Grande', 'Dulce', 'Suave',
    ],
    adjectiveFirst: false,
    fallback: 'JugadorMemo',
  },
  en: {
    animalsById: {
      1: 'Caribou', 2: 'PolarBear', 3: 'Ermine', 4: 'Fox', 5: 'Pipit', 6: 'Hummingbird', 7: 'Seal', 8: 'Sandpiper',
      9: 'Whale', 10: 'Muskox', 11: 'Wolf', 12: 'Owl', 13: 'Walrus', 14: 'Puffin', 15: 'Salmon', 16: 'Wolverine',
    },
    adjectives: [
      'Swift', 'Clever', 'Brave', 'Wise', 'Happy', 'Curious', 'Calm', 'Bold', 'Agile', 'Smart',
      'Fierce', 'Noble', 'Merry', 'Mighty', 'Sneaky', 'Playful', 'Steady', 'Nimble', 'Great', 'Bright',
    ],
    adjectiveFirst: true,
    fallback: 'PlayerMemo',
  },
}

export const animalsOf = (language: Language): string[] => Object.values(nicknameWords[language].animalsById)
