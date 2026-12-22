// One publisher per shared spec and repository. A canceled waiter must not
// let its successor pass the current owner.
export function publicationQueue() {
  const tails = new Map<string, Promise<void>>();
  return async (repository: string, spec: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    const key = repository.toLowerCase() + ":" + spec;
    const previous = tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const tail = previous.then(() => held);
    tails.set(key, tail);
    void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
    let cancel!: () => void;
    const aborted = new Promise<void>(resolve => { cancel = resolve; });
    signal.addEventListener("abort", cancel, { once: true });
    await Promise.race([previous, aborted]);
    signal.removeEventListener("abort", cancel);
    if (signal.aborted) {
      release();
      signal.throwIfAborted();
    }
    return release;
  };
}
