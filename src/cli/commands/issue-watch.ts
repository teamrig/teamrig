import { dirname } from 'node:path';
import type { KitConfig } from '../../config/types.ts';
import { ENV } from '../../core/home.ts';
import type { FileLock } from '../../core/lock.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { KIT_VERSION } from '../../core/version.ts';
import {
  BEAT_MS,
  BEAT_WORK_MAX_MS,
  formatWatchLease,
  idleDone,
  leaseHeld,
  LIFETIME_MS,
  leaseOutdated,
  lifetimeDone,
  parseWatchLease,
  readDue,
  type LastRead,
  type ProbeRound,
  type WatchLease,
} from '../../sync/watch.ts';
import { landingCheckOwed } from '../../sync/pull-news.ts';
import { GITHUB_REPOS_HOST, type WatchMarks } from '../../issues/host.ts';
import { SessionRecordStore } from '../../sessions/record.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { fileLockOf } from '../file-locks.ts';
import { connectorTeamOf, hostsOf } from '../issue-hosts.ts';
import { openTeamKit, requireConfig, type Kit } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { CONNECTOR_OFF } from '../connector-off.ts';
import { hostSessionRunOf } from '../session-process.ts';
import { githubOffBy, readSyncState } from './issue-sync-auto.ts';
import { issueSync } from './issue-sync.ts';
import { githubState, openGithubState } from '../github-state.ts';

/**
 * `issue watch`: the team's one watch on its GitHub repositories, started hidden by the hooks (`ensureWatch`). Every
 * `github.probeSeconds` it asks GitHub whether each repository changed (IssueEvents.watch: conditional reads, free when
 * nothing changed) and runs `issue sync --auto` in this process only when one did (sync/watch.ts readDue), or when the
 * last sync left a landing to look at a second time (pull-news.ts landingCheckOwed). It holds
 * a lease file with its pid and a beat, so one runs per team; it stops when the lease is another's, when the config
 * lists no repository or sets 0 seconds, under TEAMRIG_GITHUB=off, once no team session ran for 10 minutes, and once
 * it ran 24 hours. A hook of a newer kit takes over an older watch's lease, so an update reaches the watch at once.
 */

const HOUR_MS = 3_600_000;

/** The sync a change calls for, as the Stop hook used to start it: every repository, written, with its reports. */
const AUTO_SYNC: ParsedArgs = { command: 'issue sync', positionals: [], flags: new Map(), switches: new Set(['auto']), rest: [], help: false, common: new Map() };

/** Why no watch runs for this config and machine, or undefined when one should. */
export function watchOffReason(config: KitConfig, env: CliRuntime['env']): string | undefined {
  const offBy = githubOffBy(env);
  if (offBy !== undefined) {
    return `${offBy}=${CONNECTOR_OFF} turns the GitHub import off on this machine`;
  }
  // A frozen team's import runs on the machine it moved to; one here would write the copy left for a rollback (T6844).
  const moved = config.team?.moved;
  if (moved !== undefined) {
    return `the team moved to ${moved.to}: its GitHub import runs there`;
  }
  if (config.github.repos.length === 0) {
    return 'no repository is listed under github.repos';
  }
  if (config.github.probeSeconds === 0) {
    return 'github.probeSeconds is 0: the sync runs only with issue sync --yes';
  }
  return undefined;
}

function leaseLock(runtime: CliRuntime, kit: Kit, config: KitConfig, waitMs: number): FileLock {
  return fileLockOf(runtime, githubState(kit.paths).watchLock, { ...config.lock, waitMs });
}

async function readLease(runtime: CliRuntime, kit: Kit): Promise<WatchLease | undefined> {
  return parseWatchLease((await runtime.files.read(githubState(kit.paths).watch)) ?? '');
}

/**
 * Whether a lease holds the watch: fresh, of this kit's version or a newer one, and either a hook's claim on its way or
 * a process still running. An older watch's lease holds nothing, so the old code stops at its next beat.
 */
function holds(runtime: CliRuntime, lease: WatchLease | undefined, now: number, probeSeconds: number): boolean {
  if (lease === undefined || !leaseHeld(lease, now, probeSeconds) || leaseOutdated(lease, KIT_VERSION)) {
    return false;
  }
  return lease.pid === undefined || runtime.sessionProcesses.alive(lease.pid);
}

/**
 * The hooks' part (Stop and SessionStart): when no watch holds the team's lease, claims it for one on its way and
 * starts `issue watch` hidden for the team the hook runs for, so the hook neither prints nor waits. A hook that finds
 * the lease held reads one small file; the claim is checked again under the lock, which a hook never waits for
 * (another session's hook holding it is claiming the same watch, and its LockBusyError is the caller's to drop).
 */
export async function ensureWatch(runtime: CliRuntime, kit: Kit, config: KitConfig): Promise<void> {
  if (watchOffReason(config, runtime.env) !== undefined) {
    return;
  }
  // Moving an older teamrig's lease out of its old path also stops that teamrig's watch at its next beat, which then
  // finds no lease of its own.
  await openGithubState(runtime.files, kit.paths);
  const now = runtime.clock.now();
  const { probeSeconds } = config.github;
  if (holds(runtime, await readLease(runtime, kit), now, probeSeconds)) {
    return;
  }
  const claimed = await leaseLock(runtime, kit, config, 0).run(async () => {
    if (holds(runtime, await readLease(runtime, kit), now, probeSeconds)) {
      return false;
    }
    await runtime.files.write(githubState(kit.paths).watch, formatWatchLease({ pid: undefined, kitVersion: KIT_VERSION, startedAt: now, beatAt: now }));
    return true;
  });
  if (claimed) {
    await runtime.processes.startHidden({
      command: runtime.self.node,
      args: [runtime.self.script, 'issue', 'watch'],
      // Node's own folder, never the team home: Windows refuses removing a folder a process runs in, and the watch
      // runs for hours (T5882).
      cwd: dirname(runtime.self.node),
      env: { ...runtime.env, [ENV.team]: kit.paths.team },
    });
  }
}

export async function issueWatch(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const say = (line: string): void => runtime.out.stdout(line);
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'write');
  const off = watchOffReason(config, runtime.env);
  if (off !== undefined) {
    say(`OFF ${off}; no watch runs`);
    return EXIT.ok;
  }
  await openGithubState(runtime.files, kit.paths);
  const now = runtime.clock.now();
  const claimed = await leaseLock(runtime, kit, config, config.lock.waitMs).run(async () => {
    const lease = await readLease(runtime, kit);
    if (lease?.pid !== undefined && lease.pid !== runtime.pid && holds(runtime, lease, now, config.github.probeSeconds)) {
      return false;
    }
    await runtime.files.write(githubState(kit.paths).watch, formatWatchLease({ pid: runtime.pid, kitVersion: KIT_VERSION, startedAt: now, beatAt: now }));
    return true;
  });
  if (!claimed) {
    say('HELD another watch runs for this team; this one stops');
    return EXIT.ok;
  }
  try {
    say(`STOP ${await watchLoop(runtime, now)}`);
  } finally {
    await leaseLock(runtime, kit, config, config.lock.waitMs).run(async () => {
      if ((await readLease(runtime, kit))?.pid === runtime.pid) {
        await runtime.files.remove(githubState(kit.paths).watch);
      }
    });
  }
  return EXIT.ok;
}

/**
 * The watch's rounds until one ends it; it gives why it stopped. Each round reads the config afresh, so an edit to
 * the repositories or the interval counts from the next round, and keeps the marks of a repository only once a sync
 * that read it went well, so a change a failed sync missed reads as changed again.
 */
async function watchLoop(runtime: CliRuntime, startedAt: number): Promise<string> {
  const marks = new Map<string, WatchMarks>();
  let last: LastRead | undefined;
  let idleSince: number | undefined;
  for (;;) {
    const kit = await openTeamKit(runtime);
    const config = requireConfig(kit, runtime, 'write');
    const off = watchOffReason(config, runtime.env);
    if (off !== undefined) {
      return off;
    }
    if (!(await beat(runtime, kit, config))) {
      return 'another watch holds the lease';
    }
    const now = runtime.clock.now();
    if (lifetimeDone(startedAt, now)) {
      return `the watch ran ${LIFETIME_MS / HOUR_MS} hours; the next hook starts a fresh one`;
    }
    idleSince = (await anySessionRuns(runtime, kit, config)) ? undefined : (idleSince ?? now);
    if (idleDone(idleSince, now)) {
      return 'no session of the team ran for 10 minutes; the next one starts the watch again';
    }
    const renew = (): Promise<boolean> => beat(runtime, kit, config);
    const { round, pending } = await whileBeating(runtime, renew, () => probeRound(runtime, config, kit.paths.team, marks));
    if (readDue(last, await roundOwed(runtime, kit, round), now)) {
      const code = await whileBeating(runtime, renew, () => issueSync(AUTO_SYNC, runtime));
      last = { at: now, ok: code !== EXIT.failed };
      if (last.ok) {
        pending.forEach((seen, repo) => marks.set(repo, seen));
      }
      if (!(await beat(runtime, kit, config))) {
        return 'another watch holds the lease';
      }
    }
    await runtime.sleep(config.github.probeSeconds * 1000);
  }
}

/** The round as the sync should take it: one that found nothing new counts as a change while a second read is owed. */
async function roundOwed(runtime: CliRuntime, kit: Kit, round: ProbeRound): Promise<ProbeRound> {
  if (round !== 'unchanged') {
    return round;
  }
  const state = await readSyncState(runtime, kit);
  return state !== undefined && landingCheckOwed(state.pulls) ? 'changed' : round;
}

/**
 * Runs `work` while the lease's beat is renewed every BEAT_MS, for BEAT_WORK_MAX_MS at most, one renewal at a time. A renewal that fails (another
 * session's hook held the lock) is dropped: the next tick tries again, and the round's own beat after the work says
 * whether the lease is still this watch's.
 */
async function whileBeating<T>(runtime: CliRuntime, renew: () => Promise<boolean>, work: () => Promise<T>): Promise<T> {
  let renewing: Promise<void> | undefined;
  const settled = (): void => {
    renewing = undefined;
  };
  const startedAt = runtime.clock.now();
  const stop = runtime.every(BEAT_MS, () => {
    if (runtime.clock.now() - startedAt < BEAT_WORK_MAX_MS) {
      renewing ??= renew().then(settled, settled);
    }
  });
  try {
    return await work();
  } finally {
    stop();
    // A renewal still writing would put the lease back after the watch ended and removed it.
    await renewing;
  }
}

/** Renews the lease's beat while it is still this process's; false once another watch took it. */
async function beat(runtime: CliRuntime, kit: Kit, config: KitConfig): Promise<boolean> {
  return leaseLock(runtime, kit, config, config.lock.waitMs).run(async () => {
    const lease = await readLease(runtime, kit);
    if (lease?.pid !== runtime.pid) {
      return false;
    }
    await runtime.files.write(githubState(kit.paths).watch, formatWatchLease({ ...lease, beatAt: runtime.clock.now() }));
    return true;
  });
}

/** Whether any session of the team has a Claude Code process running. */
async function anySessionRuns(runtime: CliRuntime, kit: Kit, config: KitConfig): Promise<boolean> {
  const records = await new SessionRecordStore(runtime.files, kit.paths).readEach(config.sessions);
  for (const record of records.values()) {
    if (record !== undefined && (await hostSessionRunOf(runtime, record.claudePid)) !== 'other') {
      return true;
    }
  }
  return false;
}

/** Probes every repository: changed when any did (with the marks to keep once synced), else failed when one failed. */
async function probeRound(
  runtime: CliRuntime,
  config: KitConfig,
  team: string,
  marks: ReadonlyMap<string, WatchMarks>,
): Promise<{ readonly round: ProbeRound; readonly pending: ReadonlyMap<string, WatchMarks> }> {
  // The probe goes over github.repos, GitHub's list, and asks its tracker.
  const host = (await hostsOf(GITHUB_REPOS_HOST, runtime, new SecretScanner(config.register.secretPatterns), connectorTeamOf(team, config))).tracker;
  const pending = new Map<string, WatchMarks>();
  let failed = false;
  for (const repo of config.github.repos) {
    const seen = await host.watch(repo, marks.get(repo) ?? new Map());
    if (seen.kind === 'changed') {
      pending.set(repo, seen.marks);
    } else if (seen.kind === 'failed') {
      failed = true;
      runtime.out.stdout(`FAILED ${seen.reason}`);
    }
  }
  return { round: pending.size > 0 ? 'changed' : failed ? 'failed' : 'unchanged', pending };
}
