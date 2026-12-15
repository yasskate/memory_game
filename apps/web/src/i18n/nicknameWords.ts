import type { Language } from './translations'

/** Word lists for nickname suggestions (ADR-0009). Every combination must pass `validateNickname` (tested exhaustively). */
export interface NicknameWords {
  animals: readonly string[]
  adjectives: readonly string[]
  /** Spanish puts the adjective after the animal ("ZorroVeloz42"), English before ("SwiftFox42"). */
  adjectiveFirst: boolean
  /** Valid nickname used when no generated suggestion is accepted. */
  fallback: string
}

export const nicknameWords: Record<Language, NicknameWords> = {
  es: {
    animals: [
      'Zorro', 'Lobo', 'Oso', 'Gato', 'Perro', 'Tigre', 'Leon', 'Panda', 'Koala', 'Delfin',
      'Ballena', 'Tiburon', 'Aguila', 'Halcon', 'Buho', 'Cuervo', 'Colibri', 'Tortuga', 'Rana', 'Conejo',
      'Ardilla', 'Nutria', 'Jaguar', 'Puma', 'Lince', 'Venado', 'Caballo', 'Pulpo', 'Medusa', 'Camaleon',
    ],
    adjectives: [
      'Veloz', 'Astuto', 'Valiente', 'Sabio', 'Feliz', 'Curioso', 'Sereno', 'Audaz', 'Agil', 'Listo',
      'Bravo', 'Noble', 'Alegre', 'Fuerte', 'Sigiloso', 'Travieso', 'Tenaz', 'Ligero', 'Genial', 'Brillante',
    ],
    adjectiveFirst: false,
    fallback: 'JugadorMemo',
  },
  en: {
    animals: [
      'Fox', 'Wolf', 'Bear', 'Cat', 'Dog', 'Tiger', 'Lion', 'Panda', 'Koala', 'Dolphin',
      'Whale', 'Shark', 'Eagle', 'Falcon', 'Owl', 'Raven', 'Heron', 'Turtle', 'Frog', 'Rabbit',
      'Squirrel', 'Otter', 'Jaguar', 'Cougar', 'Lynx', 'Deer', 'Horse', 'Octopus', 'Crab', 'Gecko',
    ],
    adjectives: [
      'Swift', 'Clever', 'Brave', 'Wise', 'Happy', 'Curious', 'Calm', 'Bold', 'Agile', 'Smart',
      'Fierce', 'Noble', 'Merry', 'Mighty', 'Sneaky', 'Playful', 'Steady', 'Nimble', 'Great', 'Bright',
    ],
    adjectiveFirst: true,
    fallback: 'PlayerMemo',
  },
}
