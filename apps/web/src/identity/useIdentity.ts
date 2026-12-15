import { useCallback, useEffect, useRef, useState } from 'react'
import { IdentityError, type Identity, type IdentityApi } from './identityClient'

export const RETRY_INTERVAL_MS = 15_000
export const RETRY_WINDOW_MS = 300_000
const MAX_RETRIES = RETRY_WINDOW_MS / RETRY_INTERVAL_MS

export type IdentityState =
  /** No identity. `checked` tells whether the server was asked (the flow started) and answered "no session". */
  | { status: 'no-identity'; checked: boolean }
  | { status: 'loading' }
  | { status: 'identified'; identity: Identity }
  /**
   * `retry`: `waiting` = a newer web retries by itself every 15 s for 5 min (ADR-0014);
   * `exhausted` = it gave up and offers a manual retry; `none` = nothing automatic
   * (an old web should offer a reload, other failures a manual retry).
   */
  | { status: 'error'; error: IdentityError; retry: 'none' | 'waiting' | 'exhausted' }

export type IdentityResult = { ok: true; identity: Identity } | { ok: false; error: IdentityError }

interface Operation {
  name: 'session' | 'create' | 'update'
  run: () => Promise<Identity | null>
}

export interface UseIdentity {
  state: IdentityState
  identity: Identity | null
  /** The session was checked and there is none: show the nickname form. */
  needsNickname: boolean
  /** Starts the flow: looks for a session. Never creates an identity by itself. */
  start: () => Promise<void>
  createGuest: (nickname: string) => Promise<IdentityResult>
  updateNickname: (nickname: string) => Promise<IdentityResult>
  /** Manual retry of the operation that hit an error. */
  retry: () => Promise<void>
}

const toIdentityError = (error: unknown): IdentityError =>
  error instanceof IdentityError ? error : new IdentityError('server')

/**
 * Identity flow state. `api` is `null` when no API is configured: solo play never depends on it.
 * Nothing is requested until `start`, and nothing is persisted in browser storage.
 */
export function useIdentity(api: IdentityApi | null): UseIdentity {
  const [state, setState] = useState<IdentityState>({ status: 'no-identity', checked: false })
  const stateRef = useRef(state)
  const baselineRef = useRef<IdentityState>(state)
  const pendingRef = useRef<Operation | null>(null)
  const inFlightRef = useRef<Partial<Record<Operation['name'], Promise<IdentityResult>>>>({})
  const attemptsRef = useRef(0)

  const update = useCallback((next: IdentityState) => {
    stateRef.current = next
    setState(next)
  }, [])

  const run = useCallback(
    (operation: Operation, fresh: boolean): Promise<IdentityResult> => {
      const existing = inFlightRef.current[operation.name]
      if (existing) return existing
      if (fresh) {
        attemptsRef.current = 0
        baselineRef.current = stateRef.current.status === 'error' ? baselineRef.current : stateRef.current
        if (operation.name === 'session') update({ status: 'loading' })
      }
      pendingRef.current = operation

      const promise = (async (): Promise<IdentityResult> => {
        try {
          const identity = await operation.run()
          if (identity) {
            pendingRef.current = null
            update({ status: 'identified', identity })
            return { ok: true, identity }
          }
          pendingRef.current = null
          update({ status: 'no-identity', checked: true })
          return { ok: false, error: new IdentityError('unauthorized') }
        } catch (caught) {
          const error = toIdentityError(caught)
          if (error.kind === 'unauthorized') {
            // The session is absent or expired: back to no identity.
            pendingRef.current = null
            update({ status: 'no-identity', checked: true })
          } else if (error.kind === 'version-unsupported') {
            const retry = error.client !== 'new' ? 'none' : attemptsRef.current >= MAX_RETRIES ? 'exhausted' : 'waiting'
            update({ status: 'error', error, retry })
          } else if (operation.name === 'session') {
            pendingRef.current = null
            update({ status: 'error', error, retry: 'none' })
          } else {
            // A failed write is recoverable in the form: keep the previous state.
            pendingRef.current = null
            update(baselineRef.current)
          }
          return { ok: false, error }
        } finally {
          delete inFlightRef.current[operation.name]
        }
      })()
      inFlightRef.current[operation.name] = promise
      return promise
    },
    [update],
  )

  // A newer web waits for the server to catch up: retry every 15 s for 5 minutes.
  useEffect(() => {
    if (state.status !== 'error' || state.retry !== 'waiting') return
    const timer = setTimeout(() => {
      const operation = pendingRef.current
      if (!operation) return
      attemptsRef.current += 1
      void run(operation, false)
    }, RETRY_INTERVAL_MS)
    return () => clearTimeout(timer)
  }, [state, run])

  const start = useCallback(async () => {
    if (!api) return
    await run({ name: 'session', run: () => api.getSession() }, true)
  }, [api, run])

  const write = useCallback(
    (name: 'create' | 'update', nickname: string): Promise<IdentityResult> => {
      if (!api) return Promise.resolve({ ok: false, error: new IdentityError('network') })
      const call = name === 'create' ? api.createGuest.bind(api) : api.updateNickname.bind(api)
      return run({ name, run: () => call(nickname) }, true)
    },
    [api, run],
  )

  const createGuest = useCallback((nickname: string) => write('create', nickname), [write])
  const updateNickname = useCallback((nickname: string) => write('update', nickname), [write])

  const retry = useCallback(async () => {
    const operation = pendingRef.current
    if (operation) await run(operation, true)
    else await start()
  }, [run, start])

  return {
    state,
    identity: state.status === 'identified' ? state.identity : null,
    needsNickname: state.status === 'no-identity' && state.checked,
    start,
    createGuest,
    updateNickname,
    retry,
  }
}
