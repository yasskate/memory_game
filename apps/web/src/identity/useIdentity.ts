import { useCallback, useEffect, useRef, useState } from 'react'
import { IdentityError, REQUEST_TIMEOUT_MS, type Identity, type IdentityApi } from './identityClient'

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
  start: () => Promise<IdentityResult>
  createGuest: (nickname: string) => Promise<IdentityResult>
  updateNickname: (nickname: string) => Promise<IdentityResult>
  /** Manual retry of the operation that hit an error. */
  /** Manual retry of the operation that ended in an error; resolves with its authoritative result. */
  retry: () => Promise<IdentityResult>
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
  const failedRef = useRef<(() => Promise<IdentityResult>) | null>(null)
  const stateRef = useRef(state)
  /** Last state that is neither loading nor error: what a failed write goes back to. */
  const stableRef = useRef<IdentityState>(state)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      controllerRef.current?.abort()
    }
  }, [])

  const execute = useCallback(
    (kind: 'session' | 'create' | 'update', call: Call, again: () => Promise<IdentityResult>): Promise<IdentityResult> => {
      const id = ++currentIdRef.current
      controllerRef.current?.abort()
      const controller = new AbortController()
      controllerRef.current = controller
      const baseline = stableRef.current
      const isCurrent = () => mountedRef.current && currentIdRef.current === id
      const commit = (next: IdentityState) => {
        if (!isCurrent()) return
        stateRef.current = next
        if (next.status === 'identified' || next.status === 'no-identity') stableRef.current = next
        setState(next)
      }
      const deadline = Date.now() + RETRY_WINDOW_MS
      let lastVersionError: IdentityError | null = null

      /**
       * One request, capped by `min(request timeout, time left to the deadline)`. The cap is a race, so it
       * settles even when the api ignores the abort signal; the signal is aborted when the cap wins.
       */
      const attempt = async (): Promise<Identity | null> => {
        const request = new AbortController()
        const abort = () => request.abort()
        let timer: ReturnType<typeof setTimeout> | undefined
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => {
              reject(new IdentityError('network')) // first, so an abort error from the api cannot win the race
              abort()
            },
            Math.max(0, Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now())),
          )
        })
        controller.signal.addEventListener('abort', abort, { once: true })
        try {
          return await Promise.race([call(request.signal), timeout])
        } finally {
          clearTimeout(timer)
          controller.signal.removeEventListener('abort', abort)
        }
      }

      return (async (): Promise<IdentityResult> => {
        if (kind === 'session') commit({ status: 'loading' })
        for (;;) {
          if (lastVersionError && deadline - Date.now() <= 0) {
            // The window is over: no new attempt.
            if (!isCurrent()) return { ok: false, error: lastVersionError }
            failedRef.current = again
            commit({ status: 'error', error: lastVersionError, retry: 'exhausted' })
            return { ok: false, error: lastVersionError }
          }
          try {
            const identity = await attempt()
            if (!isCurrent()) return identity ? { ok: true, identity } : { ok: false, error: new IdentityError('unauthorized') }
            failedRef.current = null
            if (identity) {
              commit({ status: 'identified', identity })
              return { ok: true, identity }
            }
            commit({ status: 'no-identity', checked: true })
            return { ok: false, error: new IdentityError('unauthorized') }
          } catch (caught) {
            let error = toIdentityError(caught)
            if (!isCurrent()) return { ok: false, error }
            // The deadline cut a request of a retry loop short: that is exhaustion, not a network failure.
            if (lastVersionError && error.kind === 'network' && Date.now() >= deadline) error = lastVersionError
            if (error.kind === 'unauthorized') {
              // The session is absent or expired: back to no identity.
              commit({ status: 'no-identity', checked: true })
            } else if (error.kind === 'version-unsupported') {
              lastVersionError = error
              if (error.client === 'new' && Date.now() + RETRY_INTERVAL_MS <= deadline) {
                commit({ status: 'error', error, retry: 'waiting' })
                const waited = await sleep(RETRY_INTERVAL_MS, controller.signal)
                if (!waited || !isCurrent()) return { ok: false, error }
                continue
              }
              failedRef.current = again
              commit({ status: 'error', error, retry: error.client === 'new' ? 'exhausted' : 'none' })
            } else if (kind === 'session') {
              failedRef.current = again
              commit({ status: 'error', error, retry: 'none' })
            } else {
              // A failed write is recoverable in the form: go back to the last stable state, never to a
              // loading state whose request this write aborted.
              commit(baseline)
            }
            return { ok: false, error }
          }
        }
      })()
    },
    [],
  )

  const start = useCallback((): Promise<IdentityResult> => {
    if (!api) return Promise.resolve({ ok: false, error: new IdentityError('network') })
    // A write in flight is newer than a session lookup: let it finish.
    const writing = writingRef.current.create ?? writingRef.current.update
    if (writing) return writing
    if (!startingRef.current) {
      const promise = execute('session', signal => api.getSession(signal), () => start())
      startingRef.current = promise
      void promise.finally(() => {
        if (startingRef.current === promise) startingRef.current = null
      })
    }
    return startingRef.current
  }, [api, execute])

  const write = useCallback(
    (kind: 'create' | 'update', nickname: string): Promise<IdentityResult> => {
      if (!api) return Promise.resolve({ ok: false, error: new IdentityError('network') })
      const existing = writingRef.current[kind]
      if (existing) return existing
      startingRef.current = null
      const promise = execute(
        kind,
        signal => (kind === 'create' ? api.createGuest(nickname, signal) : api.updateNickname(nickname, signal)),
        () => write(kind, nickname),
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

  const retry = useCallback((): Promise<IdentityResult> => (failedRef.current ? failedRef.current() : start()), [start])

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
