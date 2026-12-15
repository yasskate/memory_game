import type { VersusSocket } from '../versus/socketClient'

type Listener = (...args: unknown[]) => void

/** Test double for the Socket.IO client: no network, the test plays the server. */
export class FakeSocket implements VersusSocket {
  connected = false
  connectCalls = 0
  disconnectCalls = 0
  readonly emitted: { event: string; payload: unknown; ack?: (result: unknown) => void }[] = []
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

  emit(event: string, payload: unknown, ack?: (result: unknown) => void) {
    this.emitted.push({ event, payload, ack })
    return this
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
