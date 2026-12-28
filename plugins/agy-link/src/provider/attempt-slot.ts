// Concurrency slot handle for one agy attempt.
export interface AttemptSlot {
  /** Release the concurrency slot exactly once. */
  releaseOnce: () => void
}

export function createAttemptSlot(concurrencyRelease: (() => void) | null): AttemptSlot {
  let release = concurrencyRelease
  return {
    releaseOnce: () => {
      release?.()
      release = null
    },
  }
}
