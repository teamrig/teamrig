import { ENV, type Env } from './home.ts';

/** A worker count as `TEAMRIG_CPU_WORKERS` holds one: a whole number from 1. */
const WORKER_COUNT = /^[1-9]\d*$/;

/**
 * How many processes the queued step this process runs in should run at once (T7734), from `TEAMRIG_CPU_WORKERS`;
 * undefined when the step was fitted to no count, and for a value that is no count, which nobody's step set.
 */
export function cpuWorkersOf(env: Env): number | undefined {
  const text = env[ENV.cpuWorkers];
  return text !== undefined && WORKER_COUNT.test(text) ? Number(text) : undefined;
}
