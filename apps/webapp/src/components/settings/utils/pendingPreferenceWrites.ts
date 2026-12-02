type Flush = () => Promise<unknown> | undefined

const pendingFlushes = new Set<Flush>()

/** Registers a pending preference flush handler; returns its unregister cleanup. */
export const registerPendingPreferenceFlush = (flush: Flush) => {
  pendingFlushes.add(flush)
  return () => {
    pendingFlushes.delete(flush)
  }
}

/** Sign-out awaits this first: after `signOut()` the RPC refuses the write (42501). */
export const flushPendingPreferenceWrites = async () => {
  const flushes = Array.from(pendingFlushes)
  await Promise.all(flushes.map((flush) => Promise.resolve(flush()).catch(() => undefined)))
}
