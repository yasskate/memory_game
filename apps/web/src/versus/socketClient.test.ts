import { CARD_FACE_IDS, PROTOCOL_VERSION } from '@memory-game/game'
import { describe, expect, it, vi } from 'vitest'
import { FakeSocket } from '../test/fakeSocket'
import { createVersusSocket, createVersusSocketFromEnv } from './socketClient'

describe('createVersusSocket', () => {
  it('connects to the API with credentials, the handshake auth and websocket with polling fallback', () => {
    const io = vi.fn(() => new FakeSocket())
    createVersusSocket({ baseUrl: 'https://api.test', io })
    expect(io).toHaveBeenCalledTimes(1)
    const [url, options] = io.mock.calls[0] as unknown as [string, Record<string, unknown>]
    expect(url).toBe('https://api.test')
    expect(options.withCredentials).toBe(true)
    expect(options.auth).toEqual({ protocolVersion: PROTOCOL_VERSION, cardFaceIds: [...CARD_FACE_IDS] })
    expect(options.transports).toEqual(['websocket', 'polling'])
    expect(options.reconnection).toBe(true)
    expect(options.tryAllTransports).toBe(true)
    // The hook decides when to connect.
    expect(options.autoConnect).toBe(false)
  })

  it('declares the catalog it was given', () => {
    const io = vi.fn(() => new FakeSocket())
    createVersusSocket({ baseUrl: 'https://api.test', cardFaceIds: [1, 2, 3], io })
    expect((io.mock.calls[0] as unknown as [string, { auth: unknown }])[1].auth).toEqual({
      protocolVersion: PROTOCOL_VERSION,
      cardFaceIds: [1, 2, 3],
    })
  })

  it('refuses an invalid catalog before opening anything', () => {
    const io = vi.fn(() => new FakeSocket())
    expect(() => createVersusSocket({ baseUrl: 'https://api.test', cardFaceIds: [1, 1], io })).toThrow()
    expect(io).not.toHaveBeenCalled()
  })
})

describe('createVersusSocketFromEnv', () => {
  it('returns null without VITE_API_URL: solo never opens a socket', () => {
    const io = vi.fn(() => new FakeSocket())
    expect(createVersusSocketFromEnv({}, io)).toBeNull()
    expect(io).not.toHaveBeenCalled()
  })

  it('uses VITE_API_URL when it is set', () => {
    const io = vi.fn(() => new FakeSocket())
    expect(createVersusSocketFromEnv({ VITE_API_URL: 'https://api.test/' }, io)).not.toBeNull()
    expect((io.mock.calls[0] as unknown as [string])[0]).toBe('https://api.test')
  })
})
