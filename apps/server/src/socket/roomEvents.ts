/**
 * How HTTP writes tell the rooms of this process that a match changed (cancel, release). The route emits after
 * its commit; the realtime layer subscribes and revalidates the occupants from the database. Same process only:
 * other processes learn through the notifier (LISTEN/NOTIFY). The code is never logged.
 */
export const createRoomEvents = () => {
  const listeners = new Set<(code: string, matchId?: string) => void>()
  return {
    emit: (code: string, matchId?: string) => listeners.forEach(listener => listener(code, matchId)),
    subscribe: (listener: (code: string, matchId?: string) => void) => void listeners.add(listener),
  }
}
export type RoomEvents = ReturnType<typeof createRoomEvents>
