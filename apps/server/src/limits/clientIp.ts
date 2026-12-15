import { createHmac } from 'node:crypto'
import { isIP } from 'node:net'

/**
 * Where the client IP comes from (decision for Railway; see docs/operations/manual.md).
 *
 * Railway's edge proxy documents `X-Real-IP` as the client's remote IP; `X-Forwarded-For` is not documented
 * as sanitized, so it is never read, and Fastify's `trustProxy` stays off (it would trust a spoofable chain).
 * Without configuration the socket address is used, which is always safe (on Railway it is the proxy, so all
 * clients share one bucket: too strict, never bypassable). `CLIENT_IP_HEADER=x-real-ip` is enabled per
 * environment only after verifying that the edge overwrites a client-sent `X-Real-IP`. A missing or
 * malformed header falls back to the socket address.
 */
export type ClientIpHeader = 'x-real-ip'

export const resolveClientIp = (
  request: { ip: string; headers: Record<string, string | string[] | undefined> },
  header?: ClientIpHeader,
): string => {
  if (!header) return request.ip
  const value = request.headers[header]
  return typeof value === 'string' && isIP(value) !== 0 ? value : request.ip
}

const KEY_DOMAIN = 'memo-clash:rate-limit-ip:v1'

/**
 * Keyed hash of an IP: stable for counting, but the stored key is neither a raw IP nor reversible without the
 * secret. The HMAC key is derived from the secret for this one purpose, so the secret itself never keys anything else.
 */
export const clientKeyOf = (ip: string, secret: string) => {
  const key = createHmac('sha256', secret).update(KEY_DOMAIN).digest()
  return `ip:${createHmac('sha256', key).update(ip).digest('hex').slice(0, 32)}`
}
