import { createWorker } from './worker.ts';

const DEFAULT_POLL_INTERVAL_MS = 5000;

type Level = 'info' | 'error';

/** One JSON object per line, so logs stay machine-readable (ARCHITECTURE §12.1). */
function log(level: Level, message: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ time: new Date().toISOString(), level, service: 'worker', message, ...fields });
  if (level === 'error') console.error(line);
  else console.log(line);
}

/** Fail fast on bad configuration instead of misbehaving later (ARCHITECTURE §15.4). */
function readPollInterval(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_POLL_INTERVAL_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`WORKER_POLL_INTERVAL_MS must be a positive integer, got "${raw}"`);
  }
  return value;
}

let intervalMs: number;
try {
  intervalMs = readPollInterval(process.env.WORKER_POLL_INTERVAL_MS);
} catch (error) {
  log('error', 'invalid configuration', { error: (error as Error).message });
  process.exit(1);
}

const worker = createWorker({ intervalMs });

let shuttingDown = false;
function requestShutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  log('info', 'shutdown requested', { signal });
  void worker.stop();
}
process.on('SIGINT', requestShutdown);
process.on('SIGTERM', requestShutdown);

log('info', 'worker started', { intervalMs });
try {
  await worker.start();
  log('info', 'worker stopped');
} catch (error) {
  log('error', 'worker crashed', { error: (error as Error).message });
  process.exitCode = 1;
}
