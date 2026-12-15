import type { Database } from '../db/client'
import type { ReserveGuestSlot } from './guestPlugin'
import { createAuth, type Auth, type AuthConfig, type AuthLog } from './auth'

/** What the identity routes need: Better Auth and the database for the availability check. */
export interface Identity {
  auth: Auth
  db: Database['db']
}

export const createIdentity = ({
  db,
  config,
  log,
  reserveGuestSlot,
}: {
  db: Database['db']
  config: AuthConfig
  log?: AuthLog
  reserveGuestSlot?: ReserveGuestSlot
}): Identity => ({
  auth: createAuth({ db, config, log, ...(reserveGuestSlot && { reserveGuestSlot }) }),
  db,
})
