import type { CancelReason, Difficulty, NicknameErrorCode } from '@memory-game/game'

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

export interface ChallengeErrorStrings {
  openChallenges: (max: number) => string
  activeMatch: string
  rateLimited: string
  unauthorized: string
  network: string
  server: string
  invalid: string
  notFound: string
  full: string
  expired: string
  cancelled: string
  unavailable: string
  replaced: string
  versionOld: string
  versionNew: string
  reload: string
  retry: string
  /** A lost response on creation: the challenge may exist. */
  createUncertain: string
}

export interface HomeStrings {
  heading: string
  comingSoon: string
  solo: { title: string; description: string; action: string }
  versus: { title: string; description: string; action: string }
  rooms: { title: string; description: string }
  backHome: string
  goHome: string
  nicknameChip: (nickname: string) => string
  loading: string
}

export type VersusCause = 'disconnect' | 'leave' | 'inactivity'

/** Everything the 1 vs 1 room says that is not a challenge failure. */
export interface VersusStrings {
  boardLabel: string
  hiddenCard: (position: number) => string
  revealedCard: (position: number, name: string) => string
  /** `finder` is `null` when the view does not say who found the pair (a reconnection after pairs were found). */
  matchedCard: (position: number, name: string, finder: string | null) => string
  scoreboard: string
  youSuffix: string
  offline: string
  turnNow: string
  turnWaiting: string
  pairs: (count: number) => string
  moves: (count: number) => string
  yourTurn: string
  /** Name of the sound button and the text of its two states. */
  sound: string
  soundOn: string
  soundOff: string
  /** Tab title while the tab is hidden, by priority: pause, incoming rematch offer, my turn. */
  titlePaused: string
  titleRematch: string
  titleYourTurn: string
  /** Notice over the board of a rematch's successor: who starts. */
  rematchIntro: (nickname: string) => string
  rematchIntroYou: string
  turnOf: (nickname: string) => string
  flipped: (who: string, position: number, name: string) => string
  pairFound: (who: string) => string
  noMatch: string
  /** Description of the pause dialog. */
  pausedBanner: (nickname: string) => string
  pausedTitle: string
  /** The only action of the pause dialog: leaving gives the win to the rival, so it asks first. */
  leaveMatch: string
  leaveMatchTitle: string
  leaveMatchWarning: string
  leaveMatchConfirm: string
  /** Cancels the leave confirmation while the match is paused / playing. */
  keepWaitingMatch: string
  keepPlaying: string
  /** Brief notice when the rival returns during a pause. */
  backOnline: (nickname: string) => string
  closureCancelledTitle: string
  closureExpiredTitle: string
  backHome: string
  reconnecting: string
  /** Spoken only at the 60, 30, 10 and 0 second marks. */
  secondsLeft: (seconds: number) => string
  seconds: (seconds: number) => string
  challengerAbsent: string
  challengerStillAway: string
  keepWaiting: string
  createOwn: string
  rivalLeft: string
  inactivityYou: string
  inactivityOther: (nickname: string) => string
  catalogInsufficient: string
  resultWin: string
  resultWinner: (nickname: string) => string
  resultDraw: string
  /** Accessible name of the result bar and label of its action. */
  resultLabel: string
  viewBoard: string
  viewResult: string
  forfeitSelf: Record<VersusCause, string>
  forfeitRival: Record<VersusCause, (nickname: string) => string>
  resultStats: (time: string, moves: number) => string
  rematchRequest: string
  rematchWaiting: (nickname: string) => string
  rematchOffered: (nickname: string) => string
  rematchAccept: string
  rematchDecline: string
  rematchStarting: string
  rematchRejected: string
  rematchExpired: string
  rematchCancelled: string
  /** The action offered again once an offer ended (declined or expired) while the rival is here. */
  askAgain: string
  /** The same button during the local wait after my offer was declined. */
  askAgainWait: (seconds: number) => string
  /** Visible explanation of the wait, outside the disabled button. */
  askAgainNote: (nickname: string, seconds: number) => string
  createNew: string
  rivalGone: (nickname: string) => string
  /** A finished match the server no longer holds (another process, or too long ago): no request is possible. */
  rematchUnavailable: string
  cancelled: Record<CancelReason, string>
  expiredRoom: string
}

export interface ChallengeStrings {
  createIntro: (difficulty: string) => string
  create: string
  returnToRoom: string
  backToChallenge: string
  creating: string
  shareTitle: string
  shareHint: (difficulty: string) => string
  linkLabel: string
  share: string
  whatsapp: string
  telegram: string
  copy: string
  copied: string
  copyFailed: string
  shareMessage: string
  cancel: string
  cancelled: string
  enterRoom: string
  previewLoading: string
  previewFrom: (nickname: string) => string
  previewLevel: (difficulty: string) => string
  accept: string
  roomTitle: string
  roomConnecting: string
  roomWaiting: string
  roomJoined: string
  leaveRoom: string
  errors: ChallengeErrorStrings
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
  home: HomeStrings
  challenge: ChallengeStrings
  versus: VersusStrings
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
    home: {
      heading: '¿Cómo quieres jugar?',
      comingSoon: 'Próximamente',
      solo: { title: 'Solo', description: 'Encuentra todas las parejas a tu ritmo.', action: 'Jugar solo' },
      versus: { title: 'Reto 1 contra 1', description: 'Reta a alguien con un enlace y jueguen en tiempo real.', action: 'Crear reto' },
      rooms: { title: 'Salas', description: 'Juega con más personas en una sala.' },
      backHome: 'Volver al inicio',
      goHome: 'Ir al inicio',
      nicknameChip: nickname => `Apodo: ${nickname}. Cambiar`,
      loading: 'Cargando…',
    },
    versus: {
      boardLabel: 'Tablero 1 contra 1',
      hiddenCard: n => `Carta ${n}, boca abajo`,
      revealedCard: (n, name) => `Carta ${n}, boca arriba: ${name}`,
      matchedCard: (n, name, finder) => (finder ? `Carta ${n}: ${name}, pareja de ${finder}` : `Carta ${n}: ${name}, pareja encontrada`),
      scoreboard: 'Marcador',
      youSuffix: 'tú',
      offline: 'Sin conexión',
      turnNow: 'En turno',
      turnWaiting: 'Esperando',
      pairs: n => `${n} ${n === 1 ? 'pareja' : 'parejas'}`,
      moves: spanishMoves,
      yourTurn: 'Tu turno',
      sound: 'Sonido',
      soundOn: 'activado',
      soundOff: 'silenciado',
      titlePaused: 'En pausa · Memo Clash',
      titleRematch: '¡Revancha! · Memo Clash',
      titleYourTurn: 'Tu turno · Memo Clash',
      rematchIntro: nickname => `¡Revancha! Empieza ${nickname}`,
      rematchIntroYou: '¡Revancha! Empiezas tú',
      turnOf: nickname => `Turno de ${nickname}`,
      flipped: (who, n, name) => `${who} volteó la carta ${n}: ${name}.`,
      pairFound: who => `Pareja de ${who}.`,
      noMatch: 'No coinciden.',
      pausedBanner: nickname => `${nickname} se desconectó. Si no vuelve a tiempo, perderá por abandono.`,
      pausedTitle: 'Partida en pausa',
      leaveMatch: 'Abandonar la partida',
      leaveMatchTitle: '¿Abandonar la partida?',
      leaveMatchWarning: 'Si sales, pierdes la partida.',
      leaveMatchConfirm: 'Abandonar',
      keepWaitingMatch: 'Seguir esperando',
      keepPlaying: 'Seguir jugando',
      backOnline: nickname => `¡${nickname} volvió!`,
      closureCancelledTitle: 'Partida cancelada',
      closureExpiredTitle: 'Reto vencido',
      backHome: 'Volver al inicio',
      reconnecting: 'Reconectando…',
      secondsLeft: s => (s === 0 ? 'Se acabó el plazo.' : `Quedan ${s} segundos.`),
      seconds: s => `${s} s`,
      challengerAbsent: 'El retador salió de la sala. Esperemos 1 minuto a ver si tiene el valor de enfrentarte',
      challengerStillAway: 'El retador no volvió. Puedes seguir esperando (el reto vence a las 24 horas) o crear tu propio reto.',
      keepWaiting: 'Seguir esperando',
      createOwn: 'Crear mi propio reto',
      rivalLeft: 'Tu rival salió de la sala. La partida empieza en cuanto vuelva.',
      inactivityYou: 'Llevas un rato sin jugar. Voltea una carta o perderás por abandono.',
      inactivityOther: nickname => `${nickname} lleva un rato sin jugar. Si no juega a tiempo, perderá por abandono.`,
      catalogInsufficient: 'La partida no puede empezar porque tu versión no tiene cartas suficientes. Recarga la página.',
      resultWin: '¡Ganaste!',
      resultWinner: nickname => `Ganó ${nickname}: ¡la próxima es tuya!`,
      resultDraw: 'Empate',
      resultLabel: 'Resultado',
      viewBoard: 'Ver tablero',
      viewResult: 'Ver resultado',
      forfeitSelf: {
        disconnect: 'Te desconectaste y perdiste por abandono.',
        leave: 'Saliste de la partida.',
        inactivity: 'Dejaste de jugar y perdiste por abandono.',
      },
      forfeitRival: {
        disconnect: nickname => `${nickname} se desconectó y abandonó la partida.`,
        leave: nickname => `${nickname} salió de la partida.`,
        inactivity: nickname => `${nickname} dejó de jugar y perdió por abandono.`,
      },
      resultStats: (time, moves) => `Duración ${time} · ${spanishMoves(moves)} en total`,
      rematchRequest: 'Pedir revancha',
      rematchWaiting: nickname => `Esperando la respuesta de ${nickname}…`,
      rematchOffered: nickname => `${nickname} quiere la revancha.`,
      rematchAccept: 'Aceptar revancha',
      rematchDecline: 'Rechazar',
      rematchStarting: 'Empezando la revancha…',
      rematchRejected: 'La revancha fue rechazada.',
      rematchExpired: 'La oferta de revancha venció.',
      rematchCancelled: 'La revancha se canceló porque alguien salió.',
      askAgain: 'Pedir otra vez',
      askAgainWait: seconds => `Pedir otra vez (${seconds} s)`,
      askAgainNote: (nickname, seconds) => `${nickname} rechazó la revancha. Puedes pedirla otra vez en ${seconds} s.`,
      createNew: 'Crear reto nuevo',
      rivalGone: nickname => `${nickname} salió de la sala`,
      rematchUnavailable: 'La revancha ya no está disponible. Puedes crear un reto nuevo.',
      cancelled: {
        'server-update': 'El servidor se actualizó y la partida se canceló sin resultado.',
        'both-absent': 'La partida se canceló sin resultado: ninguno de los dos volvió a tiempo.',
        'owner-lost': 'Se perdió la conexión con el servidor de la partida y se canceló sin resultado.',
        'persistence-failure': 'La partida se canceló sin resultado porque no se pudo guardar.',
        'creator-cancelled': 'El retador canceló el reto.',
      },
      expiredRoom: 'El reto venció.',
    },
    challenge: {
      createIntro: difficulty => `Nivel ${difficulty}. Se creará un enlace para compartir.`,
      create: 'Crear reto',
      returnToRoom: 'Volver a la sala',
      backToChallenge: 'Volver al reto',
      creating: 'Creando tu reto…',
      shareTitle: 'Tu reto está listo',
      shareHint: difficulty => `Nivel ${difficulty}. Comparte el enlace: vence en 24 horas.`,
      linkLabel: 'Enlace del reto',
      share: 'Compartir',
      whatsapp: 'WhatsApp',
      telegram: 'Telegram',
      copy: 'Copiar enlace',
      copied: 'Enlace copiado.',
      copyFailed: 'No pudimos copiarlo solo. Selecciona el enlace y cópialo.',
      shareMessage: 'Te reto a una partida de Memo Clash:',
      cancel: 'Cancelar reto',
      cancelled: 'Reto cancelado.',
      enterRoom: 'Esperar en la sala',
      previewLoading: 'Cargando el reto…',
      previewFrom: nickname => `${nickname} te reta a una partida 1 contra 1.`,
      previewLevel: difficulty => `Nivel ${difficulty}`,
      accept: 'Aceptar reto',
      roomTitle: 'Sala del reto',
      roomConnecting: 'Conectando con la sala…',
      roomWaiting: 'Esperando a tu rival…',
      roomJoined: 'Ya estás en la sala.',
      leaveRoom: 'Salir de la sala',
      errors: {
        openChallenges: max => `Ya tienes ${max} retos abiertos. Cancela uno o espera a que venza.`,
        activeMatch: 'Ya tienes una partida en curso. Termínala antes de empezar otra.',
        rateLimited: 'Vas muy rápido. Espera un momento e inténtalo de nuevo.',
        unauthorized: 'Tu sesión venció. Elige un apodo para continuar.',
        network: 'No pudimos conectar. Revisa tu conexión e inténtalo de nuevo.',
        server: 'Algo falló en el servidor. Inténtalo de nuevo en un momento.',
        invalid: 'Ese enlace no es válido. Pídele uno nuevo a quien te retó.',
        notFound: 'No encontramos este reto. Revisa que el enlace esté completo.',
        full: 'Este reto ya tiene rival. Pídele a quien te lo mandó que cree otro.',
        expired: 'Este reto venció. Pídele uno nuevo a quien te retó.',
        cancelled: 'Quien te retó canceló este reto.',
        unavailable: 'Los retos 1 contra 1 no están disponibles por ahora. Puedes jugar solo.',
        replaced: 'La partida continúa en otra pestaña o dispositivo.',
        versionOld: 'Hay una versión nueva, recarga la página.',
        versionNew: 'Estamos actualizando, intenta en un minuto.',
        reload: 'Recargar la página',
        retry: 'Intentar de nuevo',
        createUncertain: 'No pudimos conectar y no sabemos si tu reto se creó. Si existe y no lo usas, vence solo a las 24 horas y cuenta entre tus 3 retos abiertos hasta entonces. Puedes intentarlo de nuevo.',
      },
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
    home: {
      heading: 'How do you want to play?',
      comingSoon: 'Coming soon',
      solo: { title: 'Solo', description: 'Find every pair at your own pace.', action: 'Play solo' },
      versus: { title: '1 vs 1 challenge', description: 'Challenge someone with a link and play in real time.', action: 'Create challenge' },
      rooms: { title: 'Rooms', description: 'Play with more people in a room.' },
      backHome: 'Back to home',
      goHome: 'Go to home',
      nicknameChip: nickname => `Nickname: ${nickname}. Change`,
      loading: 'Loading…',
    },
    versus: {
      boardLabel: '1 vs 1 board',
      hiddenCard: n => `Card ${n}, face down`,
      revealedCard: (n, name) => `Card ${n}, face up: ${name}`,
      matchedCard: (n, name, finder) => (finder ? `Card ${n}: ${name}, pair found by ${finder}` : `Card ${n}: ${name}, pair found`),
      scoreboard: 'Scoreboard',
      youSuffix: 'you',
      offline: 'Offline',
      turnNow: 'On turn',
      turnWaiting: 'Waiting',
      pairs: n => `${n} ${n === 1 ? 'pair' : 'pairs'}`,
      moves: englishMoves,
      yourTurn: 'Your turn',
      sound: 'Sound',
      soundOn: 'on',
      soundOff: 'off',
      titlePaused: 'Paused · Memo Clash',
      titleRematch: 'Rematch! · Memo Clash',
      titleYourTurn: 'Your turn · Memo Clash',
      rematchIntro: nickname => `Rematch! ${nickname} starts`,
      rematchIntroYou: 'Rematch! You start',
      turnOf: nickname => `${nickname}'s turn`,
      flipped: (who, n, name) => `${who} flipped card ${n}: ${name}.`,
      pairFound: who => `Pair found by ${who}.`,
      noMatch: "They don't match.",
      pausedBanner: nickname => `${nickname} disconnected. If they don't return in time, they forfeit.`,
      pausedTitle: 'Match paused',
      leaveMatch: 'Leave the match',
      leaveMatchTitle: 'Leave the match?',
      leaveMatchWarning: 'If you leave, you lose the match.',
      leaveMatchConfirm: 'Leave',
      keepWaitingMatch: 'Keep waiting',
      keepPlaying: 'Keep playing',
      backOnline: nickname => `${nickname} is back!`,
      closureCancelledTitle: 'Match cancelled',
      closureExpiredTitle: 'Challenge expired',
      backHome: 'Back to home',
      reconnecting: 'Reconnecting…',
      secondsLeft: s => (s === 0 ? "Time's up." : `${s} seconds left.`),
      seconds: s => `${s} s`,
      challengerAbsent: "The challenger left the room. Let's wait 1 minute to see if they have the guts to face you",
      challengerStillAway: "The challenger didn't come back. You can keep waiting (the challenge lasts 24 hours) or create your own challenge.",
      keepWaiting: 'Keep waiting',
      createOwn: 'Create my own challenge',
      rivalLeft: 'Your opponent left the room. The match starts as soon as they return.',
      inactivityYou: "You haven't played for a while. Flip a card or you will forfeit.",
      inactivityOther: nickname => `${nickname} hasn't played for a while. If they don't play in time, they forfeit.`,
      catalogInsufficient: "The match can't start because your version doesn't have enough cards. Reload the page.",
      resultWin: 'You won!',
      resultWinner: nickname => `${nickname} won: the next one is yours!`,
      resultLabel: 'Result',
      viewBoard: 'View board',
      viewResult: 'View result',
      resultDraw: 'Draw',
      forfeitSelf: {
        disconnect: 'You disconnected and forfeited the match.',
        leave: 'You left the match.',
        inactivity: 'You stopped playing and forfeited the match.',
      },
      forfeitRival: {
        disconnect: nickname => `${nickname} disconnected and forfeited the match.`,
        leave: nickname => `${nickname} left the match.`,
        inactivity: nickname => `${nickname} stopped playing and forfeited the match.`,
      },
      resultStats: (time, moves) => `Duration ${time} · ${englishMoves(moves)} in total`,
      rematchRequest: 'Request a rematch',
      rematchWaiting: nickname => `Waiting for ${nickname} to answer…`,
      rematchOffered: nickname => `${nickname} wants a rematch.`,
      rematchAccept: 'Accept rematch',
      rematchDecline: 'Decline',
      rematchStarting: 'Starting the rematch…',
      rematchRejected: 'The rematch was declined.',
      rematchExpired: 'The rematch offer expired.',
      rematchCancelled: 'The rematch was cancelled because someone left.',
      askAgain: 'Ask again',
      askAgainWait: seconds => `Ask again (${seconds} s)`,
      askAgainNote: (nickname, seconds) => `${nickname} declined the rematch. You can ask again in ${seconds} s.`,
      createNew: 'New challenge',
      rivalGone: nickname => `${nickname} left the room`,
      rematchUnavailable: 'The rematch is no longer available. You can create a new challenge.',
      cancelled: {
        'server-update': 'The server was updated and the match was cancelled with no result.',
        'both-absent': 'The match was cancelled with no result: neither player came back in time.',
        'owner-lost': 'The connection to the match server was lost and the match was cancelled with no result.',
        'persistence-failure': "The match was cancelled with no result because it couldn't be saved.",
        'creator-cancelled': 'The challenger cancelled the challenge.',
      },
      expiredRoom: 'This challenge expired.',
    },
    challenge: {
      createIntro: difficulty => `${difficulty} level. A link to share will be created.`,
      create: 'Create challenge',
      returnToRoom: 'Back to the room',
      backToChallenge: 'Back to the challenge',
      creating: 'Creating your challenge…',
      shareTitle: 'Your challenge is ready',
      shareHint: difficulty => `${difficulty} level. Share the link: it expires in 24 hours.`,
      linkLabel: 'Challenge link',
      share: 'Share',
      whatsapp: 'WhatsApp',
      telegram: 'Telegram',
      copy: 'Copy link',
      copied: 'Link copied.',
      copyFailed: "We couldn't copy it automatically. Select the link and copy it.",
      shareMessage: 'I challenge you to a Memo Clash game:',
      cancel: 'Cancel challenge',
      cancelled: 'Challenge cancelled.',
      enterRoom: 'Wait in the room',
      previewLoading: 'Loading the challenge…',
      previewFrom: nickname => `${nickname} challenges you to a 1 vs 1 game.`,
      previewLevel: difficulty => `${difficulty} level`,
      accept: 'Accept challenge',
      roomTitle: 'Challenge room',
      roomConnecting: 'Connecting to the room…',
      roomWaiting: 'Waiting for your opponent…',
      roomJoined: "You're in the room.",
      leaveRoom: 'Leave the room',
      errors: {
        openChallenges: max => `You already have ${max} open challenges. Cancel one or wait for it to expire.`,
        activeMatch: 'You already have a game in progress. Finish it before starting another.',
        rateLimited: "You're going too fast. Wait a moment and try again.",
        unauthorized: 'Your session expired. Choose a nickname to continue.',
        network: "Could not connect. Check your connection and try again.",
        server: 'Something went wrong on the server. Try again in a moment.',
        invalid: 'That link is not valid. Ask for a new one.',
        notFound: "We couldn't find this challenge. Check that the link is complete.",
        full: 'This challenge already has an opponent. Ask whoever sent it to create another.',
        expired: 'This challenge expired. Ask for a new one.',
        cancelled: 'The challenger cancelled this challenge.',
        unavailable: '1 vs 1 challenges are not available right now. You can play solo.',
        replaced: 'The game continues in another tab or device.',
        versionOld: 'A new version is available, reload the page.',
        versionNew: "We're updating, try again in a minute.",
        reload: 'Reload the page',
        retry: 'Try again',
        createUncertain: "We couldn't connect and don't know whether your challenge was created. If it exists and goes unused, it expires on its own after 24 hours and counts toward your 3 open challenges until then. You can try again.",
      },
    },
  },
}
