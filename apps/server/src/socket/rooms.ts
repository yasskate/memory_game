import {
  CARD_FACE_IDS,
  PAIRS_BY_DIFFICULTY,
  serializeRoomView,
  toBoardView,
  type ClientToServerEvents,
  type ForfeitCause,
  type RematchView,
  type RoomDeadlines,
  type RoomView,
  type ServerToClientEvents,
  type VersusState,
} from '@memory-game/game'
import type { Socket } from 'socket.io'
import type { RoomSnapshot } from './admission'

/** What the server keeps on each socket. `membership` is the one seat this connection holds. */
export interface SocketData {
  connectionId: string
  userId: string
  sessionId: string
  /** The client's catalog; PR 6 intersects both players' catalogs to deal a deck. */
  cardFaceIds: number[]
  /** Subject of the per-IP limits: a keyed hash, never the IP. */
  clientKey: string
  membership?: { code: string; matchId: string; seat: 0 | 1; generation: number }
}
export type RealtimeSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>

/** What the match in progress adds to a view: its state (the board is projected with `toBoardView`), phase and deadlines. */
export interface GameView {
  state: VersusState
  phase: 'playing' | 'resolving' | 'paused' | 'finished'
  deadlines: RoomDeadlines
  summary: { durationMs: number; totalMoves: number } | null
  forfeitCause: ForfeitCause | null
  rematch: RematchView
}

/** The faces both clients can show and the server knows: what a deck can be dealt from. */
export const commonFaces = (catalogs: readonly (readonly number[])[]) => CARD_FACE_IDS.filter(id => catalogs.every(catalog => catalog.includes(id)))

interface Occupant {
  socket: RealtimeSocket
  generation: number
}

const PHASE = { waiting: 'waiting', playing: 'playing', finished: 'finished', expired: 'expired', cancelled: 'cancelled' } as const

/**
 * The in-memory side of rooms (ADR-0011, sections 1 and 4): one serialized queue per room, and which connection
 * holds each seat, with a generation per seat so a stale disconnect can be told from a current one. The match
 * itself lives in Postgres; a room here is only a cache of who is connected on this process.
 */
export const createRoomRegistry = (now: () => Date = () => new Date()) => {
  // One counter for every room and never reset: a room that is deleted and rebuilt cannot reuse a generation.
  let lastGeneration = 0
  let lastRoomId = 0
  const rooms = new Map<string, { id: number; seats: [Occupant | null, Occupant | null]; leaseDeadline?: number }>()
  const queues = new Map<string, Promise<unknown>>()

  /** Runs `task` after everything queued before it for the same room; a failing task does not block the next. */
  const enqueue = <T>(code: string, task: () => Promise<T>): Promise<T> => {
    const run = (queues.get(code) ?? Promise.resolve()).then(task, task)
    const tail = run.catch(() => undefined)
    queues.set(code, tail)
    void tail.then(() => queues.get(code) === tail && queues.delete(code))
    return run
  }

  const roomOf = (code: string) => {
    let room = rooms.get(code)
    if (!room) {
      room = { id: ++lastRoomId, seats: [null, null] }
      rooms.set(code, room)
    }
    return room
  }

  /** Puts `socket` on the seat. Returns the connection it replaced, or null (also when it already held the seat). */
  const occupy = (code: string, seat: 0 | 1, socket: RealtimeSocket) => {
    const room = roomOf(code)
    const current = room.seats[seat]
    if (current?.socket === socket) return { replaced: null, generation: current.generation }
    const generation = ++lastGeneration
    room.seats[seat] = { socket, generation }
    return { replaced: current ? { socket: current.socket, generation: current.generation } : null, generation }
  }

  /** Frees the seat if this generation, held by this very socket, still holds it. False: a newer connection owns it, ignore the event. */
  const vacate = (code: string, seat: 0 | 1, generation: number, socket: RealtimeSocket) => {
    const room = rooms.get(code)
    const holder = room?.seats[seat]
    if (!room || holder?.generation !== generation || holder.socket !== socket) return false
    room.seats[seat] = null
    if (!room.seats[0] && !room.seats[1]) rooms.delete(code)
    return true
  }

  /** `version` comes from the database (`matches.state_version`), so a rebuilt room never goes backwards. */
  const viewFor = (snapshot: RoomSnapshot, you: 0 | 1, version: number, game?: GameView): RoomView => {
    const room = roomOf(snapshot.code)
    const catalogs = room.seats.flatMap(occupant => (occupant ? [occupant.socket.data.cardFaceIds] : []))
    const blocked =
      !game && snapshot.status === 'waiting' && catalogs.length === 2 && commonFaces(catalogs).length < PAIRS_BY_DIFFICULTY[snapshot.difficulty]
    // A match cancelled while it was being played shows as cancelled whatever the game said.
    const playing = game && (snapshot.status === 'playing' || snapshot.status === 'finished') ? game : undefined
    // A finished match whose game the room already forgot: the saved result and scores, with no board (a matched
    // board cannot be rebuilt without the faces, and a face is never invented).
    const saved = !playing && snapshot.status === 'finished' ? snapshot.saved : null
    const winner = snapshot.players.find(player => player.outcome === 'win')
    const savedResult = saved ? (winner ? ({ kind: 'win', winner: winner.seat, reason: saved.reason } as const) : ({ kind: 'draw' } as const)) : null
    return serializeRoomView({
      matchId: snapshot.matchId,
      code: snapshot.code,
      difficulty: snapshot.difficulty,
      phase: playing ? playing.phase : PHASE[snapshot.status],
      cancelReason: snapshot.cancelReason,
      forfeitCause: playing?.forfeitCause ?? saved?.forfeitCause ?? null,
      startBlockedReason: blocked ? 'catalog-insufficient' : null,
      board: playing ? toBoardView(playing.state) : [],
      players: snapshot.players.map(player => ({
        seat: player.seat,
        nickname: player.nickname,
        isGuest: player.isGuest,
        moves: playing?.state.players[player.seat].moves ?? (saved ? player.moves : 0),
        pairs: playing?.state.players[player.seat].pairs ?? (saved ? player.pairs : 0),
        connected: room.seats[player.seat] !== null,
      })),
      turn: playing?.state.turn ?? 0,
      you,
      result: playing?.state.result ?? savedResult,
      summary: playing?.summary ?? (saved ? { durationMs: saved.durationMs, totalMoves: saved.totalMoves } : null),
      deadlines: playing ? playing.deadlines : snapshot.status === 'waiting' ? { waitingEndsAt: snapshot.expiresAt.toISOString() } : {},
      rematch: playing?.rematch ?? (snapshot.status === 'finished' ? (snapshot.successor ? { state: 'accepted', next: snapshot.successor } : { state: 'unavailable' }) : { state: 'none' }),
      serverNow: now().toISOString(),
      version,
    })
  }

  /** Sends every connected seat its own view. */
  const broadcast = (snapshot: RoomSnapshot, version: number, game?: GameView) => {
    const room = rooms.get(snapshot.code)
    if (!room) return
    for (const seat of [0, 1] as const) room.seats[seat]?.socket.emit('room:state', viewFor(snapshot, seat, version, game))
  }

  const occupants = (code: string) =>
    ([0, 1] as const).flatMap(seat => {
      const occupant = rooms.get(code)?.seats[seat]
      return occupant ? [{ seat, ...occupant }] : []
    })

  const codes = () => [...rooms.keys()]
  /** The room of a match by its id, found through its occupants' memberships (for notices that carry no code). */
  const codeOfMatch = (matchId: string) =>
    [...rooms].find(([, room]) => room.seats.some(occupant => occupant?.socket.data.membership?.matchId === matchId))?.[0]

  /** Identifies this incarnation of a room: a room deleted and rebuilt has another token. */
  const tokenOf = (code: string) => rooms.get(code)?.id
  /**
   * Local time (ms) before which this process may still emit for the room: the lease it last saw, measured from
   * when it asked. Only an existing, occupied room takes it (never creates one), and, when a token is given,
   * only that same incarnation: an answer that arrives after the room emptied or was rebuilt is dropped.
   */
  const setDeadline = (code: string, at: number, token?: number) => {
    const room = rooms.get(code)
    if (!room || (!room.seats[0] && !room.seats[1]) || (token !== undefined && room.id !== token)) return
    room.leaseDeadline = at
  }
  const deadlineOf = (code: string) => rooms.get(code)?.leaseDeadline

  const hasPeer = (code: string, seat: 0 | 1) => rooms.get(code)?.seats[seat === 0 ? 1 : 0] != null

  return { enqueue, occupy, vacate, viewFor, broadcast, hasPeer, occupants, codes, codeOfMatch, setDeadline, deadlineOf, tokenOf }
}

export type RoomRegistry = ReturnType<typeof createRoomRegistry>
