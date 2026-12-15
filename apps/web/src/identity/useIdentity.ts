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

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<boolean>(resolve => {
    if (signal.aborted) return resolve(false)
    const onAbort = () => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })

type Call = (signal: AbortSignal) => Promise<Identity | null>

/**
 * Identity flow state. `api` is `null` when no API is configured: solo play never depends on it.
 * Nothing is requested until `start`, and nothing is persisted in browser storage.
 *
 * Every operation gets an increasing id; only the newest one may change the state, and starting a
 * newer one aborts the older request. A write supersedes a pending `start`, and `start` is ignored
 * while a write is in flight. An operation resolves only with its final outcome: after a
 * `version-unsupported` from a newer web it keeps retrying (state `error` / `waiting`) until success,
 * a final error, or the 5-minute deadline.
 */
export function useIdentity(api: IdentityApi | null): UseIdentity {
  const [state, setState] = useState<IdentityState>({ status: 'no-identity', checked: false })
  const mountedRef = useRef(true)
  const currentIdRef = useRef(0)
  const controllerRef = useRef<AbortController | null>(null)
  const startingRef = useRef<Promise<IdentityResult> | null>(null)
  const writingRef = useRef<Partial<Record<'create' | 'update', Promise<IdentityResult>>>>({})
  const failedRef = useRef<(() => Promise<unknown>) | null>(null)
  const stateRef = useRef(state)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      controllerRef.current?.abort()
    }
  }, [])

  const execute = useCallback((kind: 'session' | 'create' | 'update', call: Call): Promise<IdentityResult> => {
    const id = ++currentIdRef.current
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    const baseline = stateRef.current
    const isCurrent = () => mountedRef.current && currentIdRef.current === id
    const commit = (next: IdentityState) => {
      if (!isCurrent()) return
      stateRef.current = next
      setState(next)
    }
    const deadline = Date.now() + RETRY_WINDOW_MS
    const rerun = () => execute(kind, call)

    return (async (): Promise<IdentityResult> => {
      if (kind === 'session') commit({ status: 'loading' })
      for (;;) {
        try {
          const identity = await call(controller.signal)
          failedRef.current = null
          if (identity) {
            commit({ status: 'identified', identity })
            return { ok: true, identity }
          }
          commit({ status: 'no-identity', checked: true })
          return { ok: false, error: new IdentityError('unauthorized') }
        } catch (caught) {
          const error = toIdentityError(caught)
          if (!isCurrent()) return { ok: false, error }
          if (error.kind === 'unauthorized') {
            // The session is absent or expired: back to no identity.
            commit({ status: 'no-identity', checked: true })
          } else if (error.kind === 'version-unsupported') {
            if (error.client === 'new' && Date.now() + RETRY_INTERVAL_MS <= deadline) {
              commit({ status: 'error', error, retry: 'waiting' })
              const waited = await sleep(RETRY_INTERVAL_MS, controller.signal)
              if (!waited || !isCurrent()) return { ok: false, error }
              continue
            }
            failedRef.current = rerun
            commit({ status: 'error', error, retry: error.client === 'new' ? 'exhausted' : 'none' })
          } else if (kind === 'session') {
            failedRef.current = rerun
            commit({ status: 'error', error, retry: 'none' })
          } else {
            // A failed write is recoverable in the form: keep the state from before the write.
            commit(baseline)
          }
          return { ok: false, error }
        }
      }
    })()
  }, [])

  const start = useCallback(async () => {
    if (!api) return
    // A write in flight is newer than a session lookup: let it finish.
    if (writingRef.current.create || writingRef.current.update) return
    if (!startingRef.current) {
      const promise = execute('session', signal => api.getSession(signal))
      startingRef.current = promise
      void promise.finally(() => {
        if (startingRef.current === promise) startingRef.current = null
      })
    }
    await startingRef.current
  }, [api, execute])

  const write = useCallback(
    (kind: 'create' | 'update', nickname: string): Promise<IdentityResult> => {
      if (!api) return Promise.resolve({ ok: false, error: new IdentityError('network') })
      const existing = writingRef.current[kind]
      if (existing) return existing
      startingRef.current = null
      const promise = execute(kind, signal =>
        kind === 'create' ? api.createGuest(nickname, signal) : api.updateNickname(nickname, signal),
      )
      writingRef.current[kind] = promise
      void promise.finally(() => {
        if (writingRef.current[kind] === promise) delete writingRef.current[kind]
      })
      return promise
    },
    [api, execute],
  )

  const createGuest = useCallback((nickname: string) => write('create', nickname), [write])
  const updateNickname = useCallback((nickname: string) => write('update', nickname), [write])

  const retry = useCallback(async () => {
    if (failedRef.current) await failedRef.current()
    else await start()
  }, [start])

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
