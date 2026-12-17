/** How long a mismatched pair stays face up before it is covered again. */
export const MISMATCH_DELAY_MS = 900

/** How long a disconnected player has to come back before losing by forfeit. */
export const DISCONNECT_GRACE_MS = 60_000

/** How long an unaccepted invitation link stays valid. */
export const INVITE_TTL_MS = 24 * 60 * 60 * 1000

/** How long a challenger who arrives to an absent creator waits before choosing to keep waiting or to create their own challenge (ADR-0011). */
export const WAITING_FOR_CHALLENGER_MS = 60_000

/** The player on turn has not flipped a card for this long: both players see a warning with a countdown. */
export const INACTIVITY_WARNING_MS = 2 * 60_000

/** The player on turn has not flipped a card for this long: they lose by forfeit (`forfeit_cause = 'inactivity'`). */
export const INACTIVITY_FORFEIT_MS = 3 * 60_000

/** How long a rematch offer stays open. */
export const REMATCH_OFFER_TTL_MS = 30_000

/** A finished room stays in memory this long; the rematch window fits inside it. */
export const FINISHED_ROOM_RETENTION_MS = 5 * 60_000

/** An instance with active rooms sends a heartbeat (and renews its room leases) this often. */
export const INSTANCE_HEARTBEAT_MS = 20_000

/** A waiting room is served by the process holding its lease; it expires this long after the last renewal. */
export const ROOM_LEASE_MS = 60_000

/** A client whose join is answered `moved` keeps asking this long: a full lease plus a margin to reconnect. */
export const MOVED_RETRY_MAX_MS = ROOM_LEASE_MS + 30_000

/** A `moved` answer may ask for more (a dead owner that is not yet sweepable), but the wait never exceeds this. */
export const MOVED_RETRY_HARD_CAP_MS = 3 * 60_000

/** An owner with active matches and no heartbeat for this long is considered dead (`cancel_reason = 'owner-lost'`). */
export const OWNER_LOST_AFTER_MS = 2 * 60_000

/** The client drops its "flipping" state when the ack has not arrived after this long. */
export const FLIP_ACK_TIMEOUT_MS = 3_000

/** A newer web talking to an older server retries this often (ADR-0014)... */
export const VERSION_RETRY_INTERVAL_MS = 15_000

/** ...for at most this long. */
export const VERSION_RETRY_MAX_MS = 5 * 60_000
