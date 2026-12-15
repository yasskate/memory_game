import { describe, expect, it } from 'vitest'
import { formatElapsed } from './formatElapsed'

describe('formatElapsed', () => {
  it.each([
    [0, '0:00'],
    [5, '0:05'],
    [59, '0:59'],
    [60, '1:00'],
    [75, '1:15'],
    [600, '10:00'],
    [6015, '100:15'],
  ])('formats %i seconds as %s', (seconds, expected) => {
    expect(formatElapsed(seconds)).toBe(expected)
  })

  it('floors fractional seconds', () => {
    expect(formatElapsed(59.9)).toBe('0:59')
    expect(formatElapsed(61.99)).toBe('1:01')
  })

  it('clamps negative and non-finite input to zero', () => {
    expect(formatElapsed(-3)).toBe('0:00')
    expect(formatElapsed(Number.NaN)).toBe('0:00')
  })
})
