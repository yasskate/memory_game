import type { Difficulty, NicknameErrorCode } from '@memory-game/game'

export type Language = 'es' | 'en'

export type NicknameFailure = 'invalid' | 'taken' | 'unauthorized' | 'network' | 'server'

export interface NicknameStrings {
  title: string
  label: string
  rules: string
  generate: string
  submitCreate: string
  submitEdit: string
  submitting: string
  checking: string
  available: string
  takenHint: string
  checkFailed: string
  saved: string
  reload: string
  /** Client-side validation messages, keyed by the shared error codes. */
  validation: Record<NicknameErrorCode, string>
  /** Failures reported by the server or the network. */
  failures: Record<NicknameFailure, string>
  versionOld: string
  versionNew: string
  versionExhausted: string
}

export interface TranslationStrings {
  title: string
  intro: string
  languageLabel: string
  movesLabel: string
  pairsLabel: string
  timeLabel: string
  matchMessage: string
  mismatchMessage: string
  bestLabel: string
  noBest: string
  newGame: string
  difficultyLabel: string
  difficulties: Record<Difficulty, string>
  boardLabel: string
  hiddenCard: string
  /** Accessible name of a face-up card, with the card's name. */
  revealedCard: (name: string) => string
  /** Shared bilingual card catalog (ADR-0013): one name per `CARD_FACE_IDS` entry; also feeds nickname suggestions. */
  cardNames: Record<number, string>
  winTitle: string
  winMessage: (moves: number) => string
  winDifficulty: (difficulty: string) => string
  /** Win time already formatted as `m:ss` (`formatElapsed`). */
  winTime: (time: string) => string
  bestResult: (moves: number) => string
  newRecord: string
  playAgain: string
  viewBoard: string
  documentTitle: string
  description: string
  nickname: NicknameStrings
}

const spanishMoves = (moves: number) => `${moves} ${moves === 1 ? 'movimiento' : 'movimientos'}`
const englishMoves = (moves: number) => `${moves} ${moves === 1 ? 'move' : 'moves'}`

export const translations: Record<Language, TranslationStrings> = {
  es: {
    title: 'Memo Clash',
    intro: 'Encuentra todas las parejas con el menor número de movimientos.',
    languageLabel: 'Idioma',
    movesLabel: 'Movimientos',
    pairsLabel: 'Parejas',
    timeLabel: 'Tiempo',
    matchMessage: '¡Pareja!',
    mismatchMessage: 'No coinciden.',
    bestLabel: 'Récord',
    noBest: '—',
    newGame: 'Nueva partida',
    difficultyLabel: 'Dificultad',
    difficulties: { easy: 'Fácil', medium: 'Medio', hard: 'Difícil' },
    boardLabel: 'Tablero de memorama',
    hiddenCard: 'Carta oculta',
    revealedCard: name => `Carta descubierta: ${name}`,
    cardNames: {
      1: 'Caribú', 2: 'Oso polar', 3: 'Armiño', 4: 'Zorro', 5: 'Bisbita', 6: 'Colibrí', 7: 'Foca', 8: 'Correlimos',
      9: 'Ballena', 10: 'Almizclero', 11: 'Lobo', 12: 'Búho', 13: 'Morsa', 14: 'Frailecillo', 15: 'Salmón', 16: 'Glotón',
    },
    winTitle: '¡Ganaste!',
    winMessage: moves => `¡Lo lograste en ${spanishMoves(moves)}!`,
    winDifficulty: difficulty => `Nivel ${difficulty}`,
    winTime: time => `Tiempo: ${time}`,
    bestResult: moves => `Tu mejor partida: ${spanishMoves(moves)}`,
    newRecord: '¡Nuevo récord!',
    playAgain: 'Jugar de nuevo',
    viewBoard: 'Ver tablero',
    documentTitle: 'Memo Clash',
    description: 'Memo Clash: un juego de memoria con tres niveles de dificultad.',
    nickname: {
      title: 'Elige tu apodo',
      label: 'Apodo',
      rules: 'De 3 a 20 caracteres: letras, números, guion o guion bajo, sin espacios.',
      generate: 'Generar otro',
      submitCreate: 'Continuar',
      submitEdit: 'Guardar apodo',
      submitting: 'Guardando…',
      checking: 'Comprobando disponibilidad…',
      available: 'Este apodo parece disponible.',
      takenHint: 'Este apodo ya está en uso.',
      checkFailed: 'No pudimos comprobar la disponibilidad, pero puedes intentarlo igualmente.',
      saved: 'Apodo guardado.',
      reload: 'Recargar la página',
      validation: {
        'nickname-too-short': 'El apodo debe tener al menos 3 caracteres.',
        'nickname-too-long': 'El apodo no puede pasar de 20 caracteres.',
        'nickname-has-spaces': 'El apodo no puede contener espacios.',
        'nickname-invalid-characters': 'Usa solo letras, números, guion o guion bajo.',
        'nickname-reserved': 'Ese apodo está reservado. Elige otro.',
      },
      failures: {
        invalid: 'El servidor no aceptó ese apodo. Prueba con otro.',
        taken: 'Ese apodo ya está en uso. Elige otro.',
        unauthorized: 'Tu sesión venció. Vuelve a elegir un apodo.',
        network: 'No pudimos conectar. Revisa tu conexión e inténtalo de nuevo.',
        server: 'Algo falló en el servidor. Inténtalo de nuevo en un momento.',
      },
      versionOld: 'Hay una versión nueva, recarga la página.',
      versionNew: 'Estamos actualizando, intenta en un minuto.',
      versionExhausted: 'No pudimos conectar. Intenta más tarde.',
    },
  },
  en: {
    title: 'Memo Clash',
    intro: 'Find every pair in as few moves as you can.',
    languageLabel: 'Language',
    movesLabel: 'Moves',
    pairsLabel: 'Pairs',
    timeLabel: 'Time',
    matchMessage: 'A pair!',
    mismatchMessage: 'No match.',
    bestLabel: 'Best',
    noBest: '—',
    newGame: 'New game',
    difficultyLabel: 'Difficulty',
    difficulties: { easy: 'Easy', medium: 'Medium', hard: 'Hard' },
    boardLabel: 'Memory game board',
    hiddenCard: 'Hidden card',
    revealedCard: name => `Revealed card: ${name}`,
    cardNames: {
      1: 'Caribou', 2: 'Polar bear', 3: 'Ermine', 4: 'Fox', 5: 'Pipit', 6: 'Hummingbird', 7: 'Seal', 8: 'Sandpiper',
      9: 'Whale', 10: 'Muskox', 11: 'Wolf', 12: 'Owl', 13: 'Walrus', 14: 'Puffin', 15: 'Salmon', 16: 'Wolverine',
    },
    winTitle: 'You won!',
    winMessage: moves => `You won in ${englishMoves(moves)}!`,
    winDifficulty: difficulty => `${difficulty} level`,
    winTime: time => `Time: ${time}`,
    bestResult: moves => `Your best game: ${englishMoves(moves)}`,
    newRecord: 'New best!',
    playAgain: 'Play again',
    viewBoard: 'View board',
    documentTitle: 'Memo Clash',
    description: 'Memo Clash: a memory game with three difficulty levels.',
    nickname: {
      title: 'Choose your nickname',
      label: 'Nickname',
      rules: '3 to 20 characters: letters, numbers, hyphen or underscore, no spaces.',
      generate: 'Generate another',
      submitCreate: 'Continue',
      submitEdit: 'Save nickname',
      submitting: 'Saving…',
      checking: 'Checking availability…',
      available: 'This nickname looks available.',
      takenHint: 'This nickname is already in use.',
      checkFailed: "We couldn't check availability, but you can still try.",
      saved: 'Nickname saved.',
      reload: 'Reload the page',
      validation: {
        'nickname-too-short': 'The nickname needs at least 3 characters.',
        'nickname-too-long': 'The nickname cannot be longer than 20 characters.',
        'nickname-has-spaces': 'The nickname cannot contain spaces.',
        'nickname-invalid-characters': 'Use only letters, numbers, hyphen or underscore.',
        'nickname-reserved': 'That nickname is reserved. Pick another one.',
      },
      failures: {
        invalid: "The server didn't accept that nickname. Try another one.",
        taken: 'That nickname is already in use. Pick another one.',
        unauthorized: 'Your session expired. Choose a nickname again.',
        network: "We couldn't connect. Check your connection and try again.",
        server: 'Something went wrong on the server. Try again in a moment.',
      },
      versionOld: 'A new version is available, reload the page.',
      versionNew: "We're updating, try again in a minute.",
      versionExhausted: "We couldn't connect. Try again later.",
    },
  },
}
