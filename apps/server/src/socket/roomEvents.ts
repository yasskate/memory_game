/**
 * How HTTP writes tell the rooms of this process that a match changed (cancel, release). The route emits after
 * its commit; the realtime layer subscribes and revalidates the occupants from the database. Same process only:
 * other processes learn through the ownership of PR 5b. The code is never logged.
 */
export const createRoomEvents = () => {
  const listeners = new Set<(code: string) => void>()
  return {
    emit: (code: string) => listeners.forEach(listener => listener(code)),
    subscribe: (listener: (code: string) => void) => void listeners.add(listener),
  }
}
export type RoomEvents = ReturnType<typeof createRoomEvents>
