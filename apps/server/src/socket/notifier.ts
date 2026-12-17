import type pg from 'pg'

const CHANNEL = 'room_changed'
const RETRY_BASE_MS = 1000
const RETRY_MAX_MS = 30_000

/**
 * Tells the other processes that a match changed over HTTP (cancel, release), through Postgres LISTEN/NOTIFY: it
 * is already there (no Redis), delivers in milliseconds, and the payload is `instanceId:matchId` (never a code).
 * A lost notification is not fatal: the owner's heartbeat revalidates its rooms from the database anyway.
 * One connection of the pool stays checked out to listen; if it cannot be had or is lost, it is released and
 * tried again with a growing wait (1 s, 2 s, ... 30 s) until it works or the notifier is closed.
 */
export const createRoomNotifier = ({
  pool,
  instanceId,
  onRemote,
  log,
}: {
  pool: Pick<pg.Pool, 'connect' | 'query'>
  instanceId: string
  /** A match changed on another process. */
  onRemote: (matchId: string) => void
  log: (message: string, fields?: Record<string, unknown>) => void
}) => {
  let client: pg.PoolClient | undefined
  let closing = false
  let timer: NodeJS.Timeout | undefined
  let failures = 0

  /** Throws the connection away (never back into the pool: it may be half open) and keeps a no-op `error` listener on it. */
  const dropped = new WeakSet<pg.PoolClient>()
  const drop = (connection: pg.PoolClient) => {
    // Once per connection: an `error` event and a rejected query can both report the same failure.
    if (dropped.has(connection)) return
    dropped.add(connection)
    connection.removeAllListeners()
    connection.on('error', () => undefined)
    try {
      connection.release(true)
    } catch {
      // Already gone: nothing to give back.
    }
    if (client === connection) client = undefined
  }

  /** At most one retry is pending, whatever number of failures reported it. */
  const retry = () => {
    if (closing || timer) return
    timer = setTimeout(() => {
      timer = undefined
      void connect()
    }, Math.min(RETRY_BASE_MS * 2 ** failures++, RETRY_MAX_MS))
    timer.unref()
  }

  const connect = async () => {
    let connection: pg.PoolClient | undefined
    try {
      connection = await pool.connect()
      if (closing) return drop(connection)
      const current = connection
      current.on('notification', message => {
        const [from, matchId] = (message.payload ?? '').split(':')
        if (from && matchId && from !== instanceId) onRemote(matchId)
      })
      current.on('error', () => {
        log('room-notifier.connection-lost')
        drop(current)
        retry()
      })
      await current.query(`listen ${CHANNEL}`)
      if (closing) return drop(current)
      client = current
      failures = 0
    } catch {
      log('room-notifier.connect-failed')
      if (connection) drop(connection)
      retry()
    }
  }

  return {
    start: connect,
    notify: (matchId: string) =>
      void pool.query('select pg_notify($1, $2)', [CHANNEL, `${instanceId}:${matchId}`]).catch(() => log('room-notifier.notify-failed')),
    close: async () => {
      closing = true
      if (timer) clearTimeout(timer)
      timer = undefined
      if (client) drop(client)
    },
  }
}
