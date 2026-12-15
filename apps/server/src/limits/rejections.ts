export interface RejectionLogOptions {
  log: (message: string, fields: Record<string, unknown>) => void
  now?: () => number
}

const MINUTE = 60_000

/**
 * Aggregates rejections instead of logging each one (ADR-0018): one line per limit and scope (e.g. a connection
 * id) and minute, emitted when that minute is over (on the next `record`) or on `flush`. Fields are limit
 * names, opaque scopes and counts: never IPs, keys or payloads.
 */
export const createRejectionLog = ({ log, now = Date.now }: RejectionLogOptions) => {
  const pending = new Map<string, { limit: string; scope?: string; rejected: number; minute: number }>()

  const emit = (entry: { limit: string; scope?: string; rejected: number; minute: number }) =>
    log('rate-limit.rejected', {
      limit: entry.limit,
      ...(entry.scope !== undefined && { scope: entry.scope }),
      rejected: entry.rejected,
      minute: new Date(entry.minute).toISOString(),
    })

  const flushBefore = (minute: number) => {
    for (const [key, entry] of pending) {
      if (entry.minute < minute) {
        pending.delete(key)
        emit(entry)
      }
    }
  }

  // Without it an isolated burst would stay pending until a later rejection or shutdown. One unref'd timer at
  // a time, aimed at the end of the current minute, so it never keeps the process alive.
  let timer: NodeJS.Timeout | undefined
  const schedule = () => {
    if (timer) return
    const current = now()
    const delay = (Math.floor(current / MINUTE) + 1) * MINUTE - current
    timer = setTimeout(() => {
      timer = undefined
      flushBefore(Math.floor(now() / MINUTE) * MINUTE)
      if (pending.size > 0) schedule()
    }, delay)
    timer.unref()
  }

  return {
    record(limit: string, scope?: string) {
      const minute = Math.floor(now() / MINUTE) * MINUTE
      flushBefore(minute)
      const key = `${minute}|${limit}|${scope ?? ''}`
      const entry = pending.get(key)
      if (entry) entry.rejected += 1
      else pending.set(key, { limit, ...(scope !== undefined && { scope }), rejected: 1, minute })
      schedule()
    },
    /** Emits everything pending and stops the timer (shutdown). */
    flush() {
      if (timer) clearTimeout(timer)
      timer = undefined
      flushBefore(Infinity)
    },
  }
}
