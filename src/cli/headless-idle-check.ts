import type { Files } from '../core/files.ts';
import type { TeamPaths } from '../core/home.ts';
import { lockHolderPid } from '../core/lock.ts';
import { RUNNER_IDLE_MS } from '../headless/runner-process.ts';
import { SessionList } from '../headless/session-list.ts';
import type { UnownedWarning } from './unowned.ts';

/** How long a runner may own no session before the lead hears of it: well past the time it ends by itself. */
export const HEADLESS_IDLE_WARN_MS = 5 * RUNNER_IDLE_MS;

export interface HeadlessIdleDeps {
  readonly files: Files;
  /** Whether a process with this pid runs. */
  readonly alive: (pid: number) => boolean;
  readonly now: number;
}

/**
 * HEADLESS-IDLE (T7985), for `check`: the team's runner of sessions with no tab still runs HEADLESS_IDLE_WARN_MS after
 * it owned its last session, though it ends by itself after RUNNER_IDLE_MS, so something holds it. The runner is the
 * whole team's, so it goes to the lead. The key file is only asked its time, that of the runner's start, and never
 * read. A session list that is damaged or cannot be read says nothing of what the runner owns, so it raises none.
 */
export async function headlessIdleWarnings(
  { files, alive, now }: HeadlessIdleDeps,
  paths: Pick<TeamPaths, 'headlessLock' | 'headlessKey' | 'headlessSessions'>,
): Promise<UnownedWarning[]> {
  const lock = await files.read(paths.headlessLock);
  const pid = lock === undefined ? undefined : lockHolderPid(lock);
  const startedAt = await files.modifiedAt(paths.headlessKey);
  if (pid === undefined || !alive(pid) || startedAt === undefined || (await ownsOrUnknown(files, paths.headlessSessions))) {
    return [];
  }
  const idleMs = now - Math.max(startedAt, (await files.modifiedAt(paths.headlessSessions)) ?? startedAt);
  if (idleMs < HEADLESS_IDLE_WARN_MS) {
    return [];
  }
  const text =
    `HEADLESS-IDLE process ${pid} runs the team's sessions with no tab and has owned none for ${Math.floor(idleMs / 60_000)} minutes, ` +
    `though it ends by itself after ${RUNNER_IDLE_MS / 60_000}: see that process ${pid} is teamrig's, then end it; no session is lost by it`;
  return [{ key: 'headless-idle', source: `the headless runner check of ${paths.headlessLock}`, text }];
}

/** Whether the list names a session, or cannot say that it names none. */
async function ownsOrUnknown(files: Files, path: string): Promise<boolean> {
  try {
    const { sessions, damaged } = await new SessionList(files, path).read();
    return damaged || sessions.length > 0;
  } catch {
    // A list a newer teamrig wrote, or one that cannot be opened: it must not stop the whole check.
    return true;
  }
}
