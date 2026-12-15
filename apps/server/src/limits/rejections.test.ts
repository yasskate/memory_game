import { describe, expect, it } from 'vitest'
import { createRejectionLog } from './rejections'

describe('createRejectionLog', () => {
  const setup = () => {
    let now = Date.UTC(2026, 0, 1, 0, 0, 10)
    const lines: Array<[string, Record<string, unknown>]> = []
    const log = createRejectionLog({ log: (message, fields) => void lines.push([message, fields]), now: () => now })
    return { log, lines, advance: (ms: number) => void (now += ms) }
  }

  it('logs nothing per rejection, then one aggregate line per limit and scope when the minute ends', () => {
    const { log, lines, advance } = setup()
    for (let i = 0; i < 50; i++) log.record('card-flip', 'conn-1')
    log.record('card-flip', 'conn-2')
    expect(lines).toEqual([])
    advance(60_000)
    log.record('card-flip', 'conn-1')
    expect(lines).toEqual([
      ['rate-limit.rejected', { limit: 'card-flip', scope: 'conn-1', rejected: 50, minute: '2026-01-01T00:00:00.000Z' }],
      ['rate-limit.rejected', { limit: 'card-flip', scope: 'conn-2', rejected: 1, minute: '2026-01-01T00:00:00.000Z' }],
    ])
  })

  it('flush emits what is pending and is idempotent', () => {
    const { log, lines } = setup()
    log.record('guest-creation')
    log.flush()
    log.flush()
    expect(lines).toEqual([['rate-limit.rejected', { limit: 'guest-creation', rejected: 1, minute: '2026-01-01T00:00:00.000Z' }]])
  })
})
