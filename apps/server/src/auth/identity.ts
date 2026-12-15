import type { Database } from '../db/client'
import { createAuth, type Auth, type AuthConfig, type AuthLog } from './auth'

/** What the identity routes need: Better Auth and the database for the availability check. */
export interface Identity {
  auth: Auth
  db: Database['db']
}

export const createIdentity = ({ db, config, log }: { db: Database['db']; config: AuthConfig; log?: AuthLog }): Identity => ({
  auth: createAuth({ db, config, log }),
  db,
})
