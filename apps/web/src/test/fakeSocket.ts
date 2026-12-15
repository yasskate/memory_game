import type { VersusSocket } from '../versus/socketClient'

type Listener = (...args: unknown[]) => void

/** Test double for the Socket.IO client: no network, the test plays the server. */
export class FakeSocket implements VersusSocket {
  connected = false
  connectCalls = 0
  /** socket.io-client keeps packets here while it is not connected and flushes them on reconnect. */
  sendBuffer: unknown[] = []
  disconnectCalls = 0
  /** The ping expired but the client has not noticed yet: `connected` is still true, packets go nowhere. */
  transportWritable = true
  /** Commands that reached the transport. All of them must be volatile and carry an ack timeout. */
  readonly emitted: { event: string; payload: unknown; volatile: boolean; ack?: (result: unknown) => void }[] = []
  /** Commands dropped because the transport was not writable. */
  readonly dropped: { event: string; payload: unknown }[] = []
  private readonly listeners = new Map<string, Set<Listener>>()

  on(event: string, listener: Listener) {
    const set = this.listeners.get(event) ?? new Set<Listener>()
    set.add(listener)
    this.listeners.set(event, set)
    return this
  }

  off(event: string, listener: Listener) {
    this.listeners.get(event)?.delete(listener)
    return this
  }

  /** `socket.volatile.timeout(ms).emit(...)`: dropped, never buffered, when the transport is not writable. */
  get volatile() {
    return {
      timeout: (ms: number) => ({
        emit: (event: string, payload: unknown, callback: (error: Error | null, result?: unknown) => void) => {
          let answered = false
          const timer = setTimeout(() => {
            if (answered) return
            answered = true
            callback(new Error('operation has timed out'))
          }, ms)
          const ack = (result: unknown) => {
            if (answered) return
            answered = true
            clearTimeout(timer)
            callback(null, result)
          }
          if (this.transportWritable) this.emitted.push({ event, payload, volatile: true, ack })
          else this.dropped.push({ event, payload })
          return this
        },
      }),
    }
  }

  connect() {
    this.connectCalls += 1
    return this
  }

  disconnect() {
    this.disconnectCalls += 1
    this.connected = false
    return this
  }

  listenerCount() {
    let total = 0
    for (const set of this.listeners.values()) total += set.size
    return total
  }

  /** The server accepted the connection. */
  open() {
    this.connected = true
    this.fire('connect')
  }

  /** The transport dropped. */
  drop(reason = 'transport close') {
    this.connected = false
    this.fire('disconnect', reason)
  }

  /** The server sent an event. */
  serverEmit(event: string, payload?: unknown) {
    this.fire(event, payload)
  }

  /** The handshake was refused. */
  refuse(data?: unknown) {
    this.connected = false
    this.fire('connect_error', Object.assign(new Error('refused'), { data }))
  }

  emitsOf(event: string) {
    return this.emitted.filter(entry => entry.event === event)
  }

  private fire(event: string, ...args: unknown[]) {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args)
  }
}
