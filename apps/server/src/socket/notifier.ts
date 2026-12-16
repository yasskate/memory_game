import type pg from 'pg'

const CHANNEL = 'room_changed'
const RECONNECT_MS = 1000

/**
 * Tells the other processes that a match changed over HTTP (cancel, release), through Postgres LISTEN/NOTIFY: it
 * is already there (no Redis), delivers in milliseconds, and the payload is `instanceId:matchId` (never a code).
 * A lost notification is not fatal: the owner's heartbeat revalidates its rooms from the database anyway.
 * One connection of the pool stays checked out to listen.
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
  let retry: NodeJS.Timeout | undefined

  const listen = async () => {
    const connected = await pool.connect()
    client = connected
    connected.on('notification', message => {
      const [from, matchId] = (message.payload ?? '').split(':')
      if (from && matchId && from !== instanceId) onRemote(matchId)
    })
    connected.on('error', () => {
      // The connection is gone: drop it and listen again; the heartbeat covers what was missed meanwhile.
      log('room-notifier.connection-lost')
      connected.removeAllListeners()
      connected.release(true)
      client = undefined
      if (!closing) retry = setTimeout(() => void listen().catch(() => undefined), RECONNECT_MS).unref()
    })
    await connected.query(`listen ${CHANNEL}`)
  }

  return {
    start: listen,
    notify: (matchId: string) =>
      void pool.query('select pg_notify($1, $2)', [CHANNEL, `${instanceId}:${matchId}`]).catch(() => log('room-notifier.notify-failed')),
    close: async () => {
      closing = true
      if (retry) clearTimeout(retry)
      client?.removeAllListeners()
      client?.release(true)
      client = undefined
    },
  }
}
