import { repoGlobsOf } from '../../src/cli/host.ts';
import { HOST_PROGRAM_TIMEOUT_MS, loadShippedHosts } from '../../src/composition/host-ports.ts';
import { nodeProgramRunner } from '../../src/core/program-runner.ts';
import type { HostGlobs } from './approval.ts';

/**
 * The real `HostGlobs` (T3448): loads every host adapter teamrig ships with, as the CLI does at its start, and reads
 * the repository globs each declares. It loads them on the first call and keeps the answer, so a merge that never
 * reaches the answerer's clearance loads no adapter.
 */
export function shippedHostGlobs(): HostGlobs {
  let globs: Promise<readonly string[]> | undefined;
  return () => {
    globs ??= loadShippedHosts(nodeProgramRunner(HOST_PROGRAM_TIMEOUT_MS)).then((shippedHosts) => repoGlobsOf({ shippedHosts }));
    return globs;
  };
}
