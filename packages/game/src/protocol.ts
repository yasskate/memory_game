/**
 * Socket.IO events between the web app and the multiplayer server.
 * Clients send intents; the server applies `versusReducer` and broadcasts `room:state`.
 * See docs/architecture/multiplayer.md.
 */
import type { Difficulty } from './types'
import type { BoardCardView, Seat, VersusResult } from './versus'

/** Wire protocol version, sent as `X-Protocol-Version` over HTTP. Bump only for an incompatible change. */
export const PROTOCOL_VERSION = 1

export type RoomStatus = 'waiting' | 'playing' | 'resolving' | 'finished'

export interface RoomPlayerView {
  seat: Seat
  nickname: string
  moves: number
  pairs: number
  connected: boolean
}

/** Everything a player needs to render a match. Sent whole on every change, so reconnecting is just receiving it again. */
export interface RoomView {
  code: string
  difficulty: Difficulty
  status: RoomStatus
  board: BoardCardView[]
  players: RoomPlayerView[]
  turn: Seat
  /** The seat of the player receiving this view. */
  you: Seat
  result: VersusResult | null
  /** Increases with every change, so clients can drop stale views. */
  version: number
}

export type JoinError = 'not-found' | 'expired' | 'full'

export type JoinAck = { ok: true; seat: Seat } | { ok: false; error: JoinError }

export interface ClientToServerEvents {
  'room:join': (payload: { code: string }, ack: (result: JoinAck) => void) => void
  'card:flip': (payload: { cardIndex: number }) => void
  'rematch:request': () => void
  'rematch:respond': (payload: { accept: boolean }) => void
  /** Leaving a match in progress forfeits it immediately. */
  'room:leave': () => void
}

export interface ServerToClientEvents {
  'room:state': (view: RoomView) => void
  /** `graceEndsAt` is an ISO timestamp, present while the opponent is disconnected. */
  'opponent:presence': (payload: { connected: boolean; graceEndsAt?: string }) => void
  'match:finished': (payload: { result: VersusResult; totalMoves: number }) => void
  'rematch:offered': () => void
  'rematch:started': (payload: { code: string }) => void
}
