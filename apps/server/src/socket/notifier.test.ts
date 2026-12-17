import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoomNotifier } from './notifier'

class FakeClient extends EventEmitter {
  released: (boolean | undefined)[] = []
  queries: string[] = []
  failListen = false
  async query(text: string) {
    this.queries.push(text)
    if (this.failListen && text.startsWith('listen')) throw new Error('listen failed')
    if (this.failListenWithError && text.startsWith('listen')) {
      this.emit('error', new Error('connection terminated'))
      throw new Error('connection terminated')
    }
  }
  /** A pg client must be released once: a second release is a bug that can corrupt the pool. */
  release(destroy?: boolean) {
    if (this.released.length > 0) throw new Error('Release called on client which has already been released to the pool.')
    this.released.push(destroy)
  }
  /** A failing LISTEN: the connection emits `error` and the pending query rejects, as pg does. */
  failListenWithError = false
}

const build = (connect: () => Promise<FakeClient>) => {
  const remote: string[] = []
  const notifier = createRoomNotifier({
    pool: { connect: connect as never, query: vi.fn(async () => ({ rows: [] })) as never },
    instanceId: 'me',
    onRemote: id => remote.push(id),
    log: () => undefined,
  })
  return { notifier, remote }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('room notifier', () => {
  it('hears other instances and ignores its own notices', async () => {
    const client = new FakeClient()
    const { notifier, remote } = build(async () => client)
    await notifier.start()
    client.emit('notification', { payload: 'other:match-1' })
    client.emit('notification', { payload: 'me:match-2' })
    expect(remote).toEqual(['match-1'])
  })

  it('keeps retrying with growing waits until it is connected', async () => {
    const client = new FakeClient()
    let attempts = 0
    const { notifier, remote } = build(async () => {
      if (++attempts < 4) throw new Error('down')
      return client
    })
    await notifier.start()
    expect(attempts).toBe(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(attempts).toBe(4)
    client.emit('notification', { payload: 'other:m' })
    expect(remote).toEqual(['m'])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(attempts).toBe(4)
  })

  it('releases a client whose LISTEN failed and tries again', async () => {
    const clients = [new FakeClient(), new FakeClient()]
    clients[0]!.failListen = true
    let next = 0
    const { notifier } = build(async () => clients[next++]!)
    await notifier.start()
    expect(clients[0]!.released).toEqual([true])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(clients[1]!.queries.some(q => q.startsWith('listen'))).toBe(true)
    expect(clients[1]!.released).toEqual([])
  })

  it('listens again after the connection is lost, as many times as it takes', async () => {
    const made: FakeClient[] = []
    let failing = false
    const { notifier } = build(async () => {
      if (failing) throw new Error('down')
      const client = new FakeClient()
      made.push(client)
      return client
    })
    await notifier.start()
    failing = true
    made[0]!.emit('error', new Error('lost'))
    await vi.advanceTimersByTimeAsync(5_000)
    failing = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(made).toHaveLength(2)
    expect(made[0]!.released).toEqual([true])
  })

  it('closing while a connection is in flight releases it and never retries', async () => {
    const late = new FakeClient()
    let resolveConnect: (client: FakeClient) => void = () => undefined
    let attempts = 0
    const { notifier } = build(() => {
      attempts += 1
      return new Promise<FakeClient>(resolve => (resolveConnect = resolve))
    })
    const starting = notifier.start()
    await notifier.close()
    resolveConnect(late)
    await starting
    expect(late.released).toEqual([true])
    await vi.advanceTimersByTimeAsync(120_000)
    expect(attempts).toBe(1)
  })

  it('survives a LISTEN that emits an error and rejects: one release, one retry, nothing unhandled', async () => {
    const clients = [new FakeClient(), new FakeClient()]
    clients[0]!.failListenWithError = true
    let next = 0
    const { notifier } = build(async () => clients[next++]!)
    await expect(notifier.start()).resolves.toBeUndefined()
    expect(clients[0]!.released).toEqual([true])
    await vi.advanceTimersByTimeAsync(60_000)
    // Exactly one retry for that failure, and it is the one that stays connected.
    expect(next).toBe(2)
    expect(clients[1]!.released).toEqual([])
  })
})
