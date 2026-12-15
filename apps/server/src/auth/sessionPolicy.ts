/** 184 days: the longest six calendar months, so the agreed period is never shortened (phase 4, adjustment 5). */
export const SESSION_EXPIRES_IN_SECONDS = 184 * 24 * 60 * 60
/** Sliding renewal: a session used after more than a day is extended to a full period again. */
export const SESSION_UPDATE_AGE_SECONDS = 24 * 60 * 60
