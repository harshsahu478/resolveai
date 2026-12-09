import { describe, expect, it, vi } from 'vitest';
import { createWorker } from './worker.ts';

describe('createWorker', () => {
  it('runs ticks repeatedly until stopped', async () => {
    const tick = vi.fn(async () => {});
    const worker = createWorker({ intervalMs: 1, tick });

    const running = worker.start();
    await vi.waitFor(() => expect(tick.mock.calls.length).toBeGreaterThanOrEqual(3));
    await worker.stop();

    await expect(running).resolves.toBeUndefined();
  });

  it('stop() waits for the in-flight tick and prevents further ticks', async () => {
    let finishTick!: () => void;
    const tick = vi.fn(() => new Promise<void>((resolve) => (finishTick = resolve)));
    const worker = createWorker({ intervalMs: 1, tick });

    void worker.start();
    await vi.waitFor(() => expect(tick).toHaveBeenCalledTimes(1));

    let stopped = false;
    const stopping = worker.stop().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stopped).toBe(false); // still waiting for the tick

    finishTick();
    await stopping;
    expect(stopped).toBe(true);
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it('stop() returns promptly instead of waiting out a long interval', async () => {
    const worker = createWorker({ intervalMs: 60_000 });
    const running = worker.start();

    const startedAt = Date.now();
    await worker.stop();
    await running;
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it('stop() is safe to call twice, and before start()', async () => {
    const unstarted = createWorker({ intervalMs: 1 });
    await expect(unstarted.stop()).resolves.toBeUndefined();

    const worker = createWorker({ intervalMs: 1 });
    void worker.start();
    await Promise.all([worker.stop(), worker.stop()]);
  });

  it('start() rejects when a tick throws, so the process can exit non-zero', async () => {
    const worker = createWorker({
      intervalMs: 1,
      tick: async () => {
        throw new Error('boom');
      },
    });

    await expect(worker.start()).rejects.toThrow('boom');
  });
});
