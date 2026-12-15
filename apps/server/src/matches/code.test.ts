import { inviteCodeSchema } from '@memory-game/game'
import { describe, expect, it } from 'vitest'
import { BASE62, generateInviteCode } from './code'

describe('generateInviteCode', () => {
  it('returns 10 base62 characters accepted by the shared schema', () => {
    for (let i = 0; i < 200; i++) expect(inviteCodeSchema.safeParse(generateInviteCode()).success).toBe(true)
  })

  it('maps random bytes onto 0-9A-Za-z', () => {
    expect(BASE62).toBe('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz')
    const bytes = Uint8Array.from([0, 1, 9, 10, 35, 36, 61, 62 * 3 + 5, 7, 8])
    expect(generateInviteCode(length => bytes.slice(0, length))).toBe('019AZaz578')
  })

  it('skips bytes >= 248, which would favor the first characters of the alphabet', () => {
    const bytes = Uint8Array.from([255, 250, 248, ...new Array(40).fill(1)])
    expect(generateInviteCode(length => bytes.slice(0, length))).toBe('1'.repeat(10))
  })

  it('asks for more bytes when too many are skipped', () => {
    const batches = [new Uint8Array(40).fill(255), new Uint8Array(40).fill(2)]
    expect(generateInviteCode(() => batches.shift() ?? new Uint8Array(40))).toBe('2'.repeat(10))
  })
})
