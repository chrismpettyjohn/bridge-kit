export interface Sleeper {
  /** Waits `ms`, or less if {@link Sleeper.wake} is called. Resolves at once if a wake came in since the last sleep. */
  sleep(ms: number): Promise<void>;
  /** Ends the current sleep early, or the next one if none is running. */
  wake(): void;
}

/** A sleep that something else (a push event, a queued command) can cut short. */
export function createSleeper(): Sleeper {
  let pending = false;
  let wakeUp: (() => void) | null = null;
  return {
    sleep(ms) {
      if (pending) {
        pending = false;
        return Promise.resolve();
      }
      return new Promise(resolve => {
        const done = () => {
          clearTimeout(timer);
          wakeUp = null;
          pending = false;
          resolve();
        };
        const timer = setTimeout(done, ms);
        wakeUp = done;
      });
    },
    wake() {
      if (wakeUp) wakeUp();
      else pending = true;
    },
  };
}
