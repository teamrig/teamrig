import { join } from 'node:path';
import { KIT_VERSION } from '../core/version.ts';
import { FakeSessionProcesses } from './fake-session-processes.ts';

/** The pid of the step that holds the lock in {@link heldBy} and of the one waiting in {@link waiterAhead}. */
export const OTHER = 9001;

/** A host lock another step holds: taken at 09:50 by `OTHER`, lasting to `expiresAt`. */
export function heldBy(expiresAt: string = '2030-01-08T12:20:00.000Z'): string {
  return JSON.stringify({ token: 'other', pid: OTHER, session: 'po', purpose: 'heavy: build', kit: KIT_VERSION, acquiredAt: '2030-01-08T09:50:00.000Z', expiresAt });
}

/**
 * The ticket, `[path, text]`, of another step waiting in the line of the host lock at `lockPath` since `arrivedAt`, run
 * by `OTHER`. Nothing runs on the host then, so a step behind it is refused once its own wait runs out (T7777).
 */
export function waiterAhead(lockPath: string, arrivedAt: string = '2030-01-08T09:50:00.000Z'): [string, string] {
  const name = `${String(Date.parse(arrivedAt)).padStart(15, '0')}-other.json`;
  const ticket = { id: 'other', pid: OTHER, session: 'po', purpose: 'heavy: build', kit: KIT_VERSION, arrivedAt, expiresAt: '2030-01-08T12:20:00.000Z' };
  return [join(`${lockPath}.queue`, name), JSON.stringify(ticket)];
}

/** {@link otherRuns} with the harness's own process beside it, so a second command sees the first one's ticket as live. */
export function bothRun(): FakeSessionProcesses {
  return otherRuns().add({ pid: 4242, parentPid: 1, name: 'node', commandLine: 'node cli.ts queue' });
}

/** `OTHER` runs, so its lock is live until it expires. */
export function otherRuns(): FakeSessionProcesses {
  return new FakeSessionProcesses().add({ pid: OTHER, parentPid: 1, name: 'node', commandLine: 'node cli.ts queue' });
}
