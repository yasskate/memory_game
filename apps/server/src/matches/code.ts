import { INVITE_CODE_LENGTH } from '@memory-game/game'
import { randomBytes } from 'node:crypto'

export const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

// 248 = 4 * 62. Bytes below it map onto the alphabet evenly; the other 8 values would favor the first characters.
const UNBIASED_BELOW = 248

/** A cryptographically random invitation code: 10 base62 characters (about 59 bits). `bytes` is injectable for tests. */
export const generateInviteCode = (bytes: (length: number) => Uint8Array = randomBytes): string => {
  let code = ''
  while (code.length < INVITE_CODE_LENGTH) {
    for (const byte of bytes(INVITE_CODE_LENGTH * 3)) {
      if (byte >= UNBIASED_BELOW) continue
      code += BASE62[byte % BASE62.length]
      if (code.length === INVITE_CODE_LENGTH) break
    }
  }
  return code
}
