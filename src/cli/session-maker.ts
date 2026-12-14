import { basename, join } from 'node:path';
import { parseSnapshot } from '../budget/snapshot.ts';
import type { StampMaker } from '../core/stamp.ts';
import { isUnsupported } from '../ports/host/index.ts';
import { hostOf } from './host.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * The session that runs this command (a commit's stamp, a case record's context), from the host's launcher and the
 * session's last status snapshot; undefined on a host with no launcher, or outside any session of it (a person's own
 * commit names no maker). An effort the host forces on every session beats the one the snapshot read.
 */
export async function makerOf(runtime: CliRuntime, snapshotDir: string): Promise<StampMaker | undefined> {
  const { launcher } = hostOf(runtime);
  if (isUnsupported(launcher)) {
    return undefined;
  }
  const identity = launcher.identity();
  if (identity.sessionId === undefined) {
    return undefined;
  }
  // The id names a file in the snapshot folder; one that would leave it reads no snapshot.
  const fileName = `${identity.sessionId}.json`;
  const text = basename(fileName) === fileName ? await runtime.files.read(join(snapshotDir, fileName)) : undefined;
  const snapshot = text === undefined ? undefined : parseSnapshot(text);
  return {
    program: launcher.programName,
    version: snapshot?.hostVersion ?? undefined,
    model: snapshot?.model ?? undefined,
    effort: identity.forcedEffort ?? snapshot?.effort ?? undefined,
  };
}
