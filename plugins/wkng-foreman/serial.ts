/** Runs tasks one at a time, in the order given. A failed task goes to `onError` and the next still runs. */
export function serial(onError: (error: unknown) => void) {
  let tail = Promise.resolve();
  return {
    run(task: () => Promise<void>): void {
      tail = tail.then(task).catch(onError);
    },
    /** Resolves once no task is left, including any added while waiting. */
    async drained(): Promise<void> {
      let seen;
      do {
        seen = tail;
        await seen;
      } while (seen !== tail);
    },
  };
}
