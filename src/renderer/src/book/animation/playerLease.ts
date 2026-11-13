import type { WorldAnimationSurface } from '../../../../shared/world-animations'

const activeLeases = new Map<WorldAnimationSurface, symbol>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

/**
 * Claim the single RAF lease for a surface (`'book'` or `'mini'`).
 * Acquiring a lease replaces any stale owner on the same surface so at most
 * one bounded animation loop runs per surface.
 */
export function acquireAnimationLease(surface: WorldAnimationSurface, owner: symbol): void {
  if (activeLeases.get(surface) === owner) return
  activeLeases.set(surface, owner)
  notify()
}

/** Release the surface lease only if `owner` still holds it. */
export function releaseAnimationLease(surface: WorldAnimationSurface, owner: symbol): void {
  if (activeLeases.get(surface) !== owner) return
  activeLeases.delete(surface)
  notify()
}

/** Check whether `owner` currently holds the active lease for `surface`. */
export function hasAnimationLease(surface: WorldAnimationSurface, owner: symbol): boolean {
  return activeLeases.get(surface) === owner
}

/** Subscribe to surface lease ownership changes. Returns an unsubscribe callback. */
export function subscribeAnimationLeases(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Count currently active surface leases across the renderer. */
export function activeAnimationLeaseCount(): number {
  return activeLeases.size
}

/** Reset module-level leases between unit tests. */
export function resetAnimationLeasesForTest(): void {
  activeLeases.clear()
  listeners.clear()
}
