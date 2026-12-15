import type { LimitDefinition } from './limiter'

// Quotas of the phase 5 plan ("Datos, cuotas y logs") and ADR-0018. Only GUEST_CREATION_LIMIT is wired so far;
// the others are ready for the challenge, room and socket PRs.

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

/** Guest sessions created from one IP. Postgres-backed. */
export const GUEST_CREATION_LIMIT: LimitDefinition = { name: 'guest-creation', limit: 20, windowMs: HOUR }
/** Challenges created by one identity. Postgres-backed. */
export const CHALLENGE_CREATION_LIMIT: LimitDefinition = { name: 'challenge-creation', limit: 10, windowMs: HOUR }
/** `room:join` attempts from one IP. Postgres-backed. */
export const ROOM_JOIN_LIMIT: LimitDefinition = { name: 'room-join', limit: 30, windowMs: MINUTE }
/** `card:flip` commands on one connection. In memory, one connection limiter each. */
export const CARD_FLIP_LIMIT: LimitDefinition = { name: 'card-flip', limit: 10, windowMs: SECOND }
/** `rematch:request` commands on one connection. In memory. */
export const REMATCH_REQUEST_LIMIT: LimitDefinition = { name: 'rematch-request', limit: 5, windowMs: MINUTE }
