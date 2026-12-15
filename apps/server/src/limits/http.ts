import type { FastifyRequest } from 'fastify'
import type pg from 'pg'
import { clientKeyOf, resolveClientIp, type ClientIpHeader } from './clientIp'
import { GUEST_CREATION_LIMIT } from './definitions'
import { createLimiter, type TransactionLike } from './limiter'
import { createRejectionLog } from './rejections'

export interface HttpLimitsOptions {
  pool: Pick<pg.Pool, 'query'>
  /** Keys the IP hash; the auth secret is fine (never logged). */
  secret: string
  clientIpHeader?: ClientIpHeader | undefined
  now?: (() => number) | undefined
  /** Aggregated rejection lines go here (defaults to nowhere). */
  log?: ((message: string, fields: Record<string, unknown>) => void) | undefined
}

/** What HTTP routes need to apply Postgres-backed limits per client IP. */
export const createHttpLimits = ({ pool, secret, clientIpHeader, now, log }: HttpLimitsOptions) => {
  const limiter = createLimiter({ pool, ...(now && { now }) })
  return {
    limiter,
    /** Passed to the identity plugin: takes a guest-creation slot inside the creation transaction. */
    reserveGuestSlot: (tx: TransactionLike, subject: string) => limiter.consumeIn(tx, GUEST_CREATION_LIMIT, subject),
    rejections: createRejectionLog({ log: log ?? (() => {}), ...(now && { now }) }),
    /** Subject for per-IP limits. */
    clientKey: (request: Pick<FastifyRequest, 'ip' | 'headers'>) => clientKeyOf(resolveClientIp(request, clientIpHeader), secret),
  }
}

export type HttpLimits = ReturnType<typeof createHttpLimits>
