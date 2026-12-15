import type { ChallengeErrorStrings } from '../i18n/translations'
import type { VersusFailure } from '../hooks/useVersusGame'

/** What every challenge failure (HTTP, join ack, socket) is reduced to before it is translated. */
export interface Failure {
  kind: string
  limit?: { kind: string; max: number }
  client?: 'old' | 'new'
}

export interface FailureMessage {
  message: string
  /** An old web build: the only way forward is to reload. */
  reload: boolean
  /** Trying the same request again can help (a network or server hiccup, a rate limit, a server update). */
  retryable: boolean
}

/** Actionable, translated copy for a failure: what happened and what to do, never a code. */
export function describeFailure(errors: ChallengeErrorStrings, failure: Failure): FailureMessage {
  const plain = (message: string, retryable = false): FailureMessage => ({ message, reload: false, retryable })
  switch (failure.kind) {
    case 'quota-exceeded':
      return plain(failure.limit?.kind === 'open-challenges' ? errors.openChallenges(failure.limit.max) : errors.activeMatch)
    case 'rate-limited':
      return plain(errors.rateLimited, true)
    case 'unauthorized':
      return plain(errors.unauthorized)
    case 'network':
    case 'disconnected':
    case 'timeout':
      return plain(errors.network, true)
    case 'invalid':
      return plain(errors.invalid)
    case 'not-found':
      return plain(errors.notFound)
    case 'full':
      return plain(errors.full)
    case 'expired':
      return plain(errors.expired)
    case 'cancelled':
      return plain(errors.cancelled)
    case 'unavailable':
      return plain(errors.unavailable)
    case 'replaced':
      return plain(errors.replaced)
    case 'version-unsupported':
      return failure.client === 'old' ? { message: errors.versionOld, reload: true, retryable: false } : plain(errors.versionNew, true)
    default:
      return plain(errors.server, true)
  }
}

/** The socket hook's failure in the shape `describeFailure` reads. */
export function fromVersusFailure(failure: VersusFailure): Failure {
  if (failure.kind === 'version') return { kind: 'version-unsupported', client: failure.client }
  if (failure.kind === 'quota-exceeded') return { kind: 'quota-exceeded', limit: failure.limit }
  // The reason of the last failed join (full, expired, cancelled, not-found, ...) decides the message.
  if (failure.kind === 'join-failed') return { kind: failure.error }
  return { kind: failure.kind }
}

/** Reads the failure fields off an error thrown by a client (`MatchesError`, `IdentityError`, ...). */
export const toFailure = (error: unknown): Failure => {
  const { kind, limit, client } = (error ?? {}) as Partial<Failure>
  return { kind: typeof kind === 'string' ? kind : 'server', limit, client }
}
