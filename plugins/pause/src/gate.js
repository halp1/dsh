/**
 * Which Sessions are paused, and the waiting that follows from it.
 * @module dsh-plugin-pause/gate
 */

/** Resolve with `promise`, or reject with the signal's reason once it aborts. */
function orAborted(promise, signal) {
  if (signal === undefined) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
}

export class SessionGate {
  #paused = new Map();
  #parentOf;

  /** @param {(sessionId: string) => string | undefined} parentOf - the Session that spawned a subagent Session. */
  constructor(parentOf) {
    this.#parentOf = parentOf;
  }

  /** The Session itself, then every Session above it. */
  #lineage(sessionId) {
    const chain = new Set();
    let id = sessionId;
    while (id !== undefined && !chain.has(id)) {
      chain.add(id);
      id = this.#parentOf(id);
    }
    return [...chain];
  }

  #holder(sessionId) {
    const id = this.#lineage(sessionId).find(entry => this.#paused.has(entry));
    return this.#paused.get(id);
  }

  /** Whether the Session is held, by its own pause or by one above it. */
  isPaused(sessionId) {
    return this.#holder(sessionId) !== undefined;
  }

  pause(sessionId) {
    if (!this.#paused.has(sessionId)) this.#paused.set(sessionId, Promise.withResolvers());
  }

  /** Drop the pause placed on exactly this Session. */
  release(sessionId) {
    const entry = this.#paused.get(sessionId);
    this.#paused.delete(sessionId);
    entry?.resolve();
  }

  /** Let the Session run again, which also lifts any pause it inherits. */
  resume(sessionId) {
    for (const id of this.#lineage(sessionId)) this.release(id);
  }

  releaseAll() {
    for (const id of [...this.#paused.keys()]) this.release(id);
  }

  /**
   * Resolve once nothing holds the Session.
   * Rejects with the abort reason, so Stop works while paused.
   */
  async wait(sessionId, signal) {
    let holder = this.#holder(sessionId);
    while (holder !== undefined) {
      signal?.throwIfAborted();
      await orAborted(holder.promise, signal);
      holder = this.#holder(sessionId);
    }
  }
}

/**
 * Forward a model stream, withholding chunks while the Session is paused.
 *
 * The source is read continuously into a queue, so a pause neither drops the
 * response nor trips the provider's idle timeout, and resuming needs no new
 * request.
 */
export async function* holdStream(source, gate, sessionId, signal) {
  const iterator = source[Symbol.asyncIterator]();
  const queue = [];
  let ended = false;
  let failure;
  let stopped = false;
  let wake = () => {};

  const pump = async () => {
    try {
      while (!stopped) {
        const step = await iterator.next();
        if (step.done) break;
        queue.push(step.value);
        wake();
      }
    } catch (error) {
      failure = { error };
    }
    ended = true;
    wake();
  };
  void pump();

  try {
    while (true) {
      await gate.wait(sessionId, signal);
      if (queue.length > 0) {
        yield queue.shift();
      } else if (failure !== undefined) {
        throw failure.error;
      } else if (ended) {
        return;
      } else {
        await new Promise((resolve) => {
          wake = resolve;
        });
      }
    }
  } finally {
    stopped = true;
    // Not awaited: a generator parked on a read settles return() only after that read.
    if (!ended) Promise.resolve(iterator.return?.()).catch(() => {});
  }
}
