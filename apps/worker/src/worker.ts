import { setTimeout as sleepFor } from 'node:timers/promises';

export interface WorkerOptions {
  /** Pause between ticks, in milliseconds. */
  intervalMs: number;
  /**
   * One unit of background work. Milestone 0 has none, so the default does
   * nothing; outbox polling replaces it in Milestone 4 (ARCHITECTURE §8).
   */
  tick?: () => Promise<void>;
}

export interface Worker {
  /** Runs ticks until stop() is called. Resolves once the loop has exited. */
  start(): Promise<void>;
  /** Stops new ticks, waits for the current tick to finish (§8.4). Safe to call more than once. */
  stop(): Promise<void>;
}

export function createWorker({ intervalMs, tick = async () => {} }: WorkerOptions): Worker {
  const stopSignal = new AbortController();
  let loop: Promise<void> | undefined;

  async function run(): Promise<void> {
    while (!stopSignal.signal.aborted) {
      await tick();
      await sleep(intervalMs, stopSignal.signal);
    }
  }

  return {
    start() {
      loop ??= run();
      return loop;
    },
    async stop() {
      stopSignal.abort();
      // Swallow a failed loop here: start()'s caller already receives that error.
      await loop?.catch(() => {});
    },
  };
}

/** Waits `ms`, but returns early (without throwing) when `signal` aborts. */
async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  try {
    await sleepFor(ms, undefined, { signal });
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}
