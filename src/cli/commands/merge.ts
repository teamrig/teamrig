import { snapshotDirOf } from '../../budget/snapshot.ts';
import { LeadTree } from '../../config/lead-tree.ts';
import { teamRequestsOf } from '../../delivery/line-requests.ts';
import { burstRushOf } from '../../delivery/line-rush.ts';
import { deliveryPlaces, detachedDirOf, detachedLogOf, teamPlace } from '../../delivery/places.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { GateHolds } from '../../merge/gate-holds.ts';
import { mergeBranch } from '../../merge/merge.ts';
import { MergeLog } from '../../merge/merge-log.ts';
import { ReviewHolds } from '../../merge/review-holds.ts';
import { registerTaskOf } from '../register-task.ts';
import { UsageError, type ParsedArgs } from '../args.ts';
import { hostLockOf, logLineOf, nextResetFrom } from '../delivery-ports.ts';
import { lineAdmissionOf } from '../line-admission.ts';
import { callerOf } from '../inputs.ts';
import { openTeamKit, requireConfig, rosterOf, sessionIdOf, teamZone } from '../kit.ts';
import { ownerProofReader, teamProofState } from '../owner-proof-act.ts';
import { refuseUnderParentLock } from '../parent-lock.ts';
import { EXIT, RefusedError, WithdrawnError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { savedKeyLine, wireSavedKey } from '../saved-key-helper.ts';
import { hiddenVariablesOf } from '../secret-env.ts';
import { credentialFreeHooks } from '../../deploy/hooks.ts';
import { stoppableHooks, stoppableLock, stoppableSleep, stoppableSteps, stoppedWhileWaiting, unlessStopped, watchStarters } from '../stoppable.ts';
import { arrivedAtOf, claimedOf, detachedIdOf, detachedPlacesOf, detachedReporting, detachedRunIdOf, reportError, startDetached, startedOnTurn, UNREPORTED, unwatched, type Reporting } from './detached-run.ts';
import { MERGE_SWITCHES } from './merge-args.ts';

/**
 * `teamrig merge [--keep-remote] [--no-delete-local]`: merges the branch checked out in the current folder into origin's
 * default branch (src/merge/merge.ts). Refused for a branch it must not merge, from
 * `delivery.schedule.queueCutoffUtc` to midnight UTC and in the `resetBlackoutHours` before the weekly token reset;
 * it waits up to `delivery.wait.maxMinutes` for deploy freezes on what the push deploys and for the host lock, then
 * rebases, runs the repo's dependency check and review gate (the decision record gate reads the team's task folders
 * before that) and, under `pushGuard.pushToProtected: gated`, the
 * self-merge gates, and pushes, each a queued step in the ledger. Once the shell that started it ends, it stops waiting,
 * or kills the step it runs (exit 129) and frees the lock. A repository with a merge command runs it in place of the
 * push. With `--detach` it parks the merge for the host's dispatcher and returns at once (T5419), as `teamrig queue
 * --detach` does: the detached run waits in line with no shell held open, and its session's inbox hears when it gets
 * its turn and how it ended. Exit 0 merged (or detached), 1 failed or stopped, 2 refused, 75 the merge command waits:
 * run it again once the branch is merged.
 */
export async function merge(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const detach = args.switches.has('detach');
  if (detach && args.flags.has('detached-run')) {
    throw new UsageError('--detached-run is set by --detach: give only --detach');
  }
  const detachedId = detachedRunIdOf(args);
  const claimed = claimedOf(args);
  const arrivedAt = arrivedAtOf(args, runtime.clock.now());
  const caller = callerOf(args.flags, runtime.env);
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const zone = teamZone(config, runtime);
  const session = sessionIdOf(await rosterOf(runtime, kit, config), caller);
  const { delivery, budget } = config;
  const places = deliveryPlaces(delivery, kit.paths);
  const say = logLineOf(runtime, zone);
  const tree = new LeadTree(config);
  const lock = hostLockOf(runtime, places.hostLock, delivery.queue, config.open.headroom, lineAdmissionOf(runtime, kit, config), zone, teamRequestsOf(runtime.files, kit.paths, config.priorities, burstRushOf(runtime.files, kit.paths.bursts, runtime.clock)));
  await refuseUnderParentLock(runtime, lock, say, zone, 'teamrig merge');
  const branch = runtime.mergeGit.checkoutOf(runtime.cwd)?.branch;
  if (detach) {
    if (branch === undefined) {
      throw new UsageError('--detach merges the branch checked out here, and this folder has none: run it in the branch\'s checkout');
    }
    const id = detachedIdOf(runtime.clock.now(), runtime.pid);
    const switches = MERGE_SWITCHES.filter((name) => name !== 'detach' && name !== 'claimed' && args.switches.has(name)).map((name) => `--${name}`);
    return await startDetached(runtime, detachedPlacesOf(kit, config, id), { id, session, what: `merge ${branch}`, argv: ['merge', '--detached-run', id, '--session', session, ...switches] });
  }
  const reporting =
    detachedId === undefined
      ? UNREPORTED
      : await detachedReporting(runtime, kit, config, say, {
          command: 'merge',
          id: detachedId,
          session,
          what: `merge ${branch ?? runtime.cwd}`,
          log: detachedLogOf(delivery, kit.paths, detachedId),
          dir: detachedDirOf(delivery, kit.paths),
          claimed,
          arrivedAt,
        });
  const watching = detachedId === undefined ? await watchStarters(runtime, say) : unwatched();
  try {
    const { stop } = watching;
    const end = await unlessStopped(
      stop,
      mergeBranch(
        {
          delivery,
          places,
          zone,
          inTeam: (path) => teamPlace(kit.paths, path),
          review: { reviewPaths: config.pushGuard.reviewPaths, tree, roles: config.roles },
          gated: config.pushGuard.pushToProtected === 'gated' ? { tree, roles: config.roles, commits: config.commits } : undefined,
          tasksFolder: kit.paths.tasks,
          focus: config.priorities,
          licenses: config.licenses,
          ownerApproval: { team: kit.paths.team, owner: config.register.ownerSource, state: await teamProofState(runtime, kit.paths, config) },
        },
        {
          git: runtime.mergeGit,
          steps: stoppableSteps(runtime.steps, stop),
          hooks: credentialFreeHooks(stoppableHooks(runtime.hooks, stop), config.delivery.passEnv, await hiddenVariablesOf(runtime, config)),
          scanner: new SecretScanner(config.register.secretPatterns),
          files: runtime.files,
          memory: runtime.memory,
          pid: runtime.pid,
          alive: (pid) => runtime.sessionProcesses.alive(pid),
          reviewHolds: new ReviewHolds(runtime.files, places.reviewHolds),
          gateHolds: new GateHolds(runtime.files, places.gateHolds),
          merges: new MergeLog(runtime.files, places.merges),
          commitLog: runtime.commitLog,
          taskOf: registerTaskOf(runtime.files, kit.paths.events),
          ownerProof: ownerProofReader(runtime, kit.paths, config),
          clock: runtime.clock,
          sleep: stoppableSleep(runtime.sleep, stop),
          lock: startedOnTurn(stoppableLock(lock, stop), reporting),
          env: runtime.env,
          platform: runtime.platform,
          nextReset: nextResetFrom(runtime, budget, snapshotDirOf(budget, kit.paths)),
          newId: () => runtime.newId(),
          useSavedKey: async (mainDir) => say(savedKeyLine(await wireSavedKey(runtime, mainDir))),
          say,
        },
        {
          session,
          dir: runtime.cwd,
          keepRemote: args.switches.has('keep-remote'),
          keepLocal: args.switches.has('no-delete-local'),
          ...(arrivedAt === undefined ? {} : { arrivedAt }),
          ...(detachedId === undefined ? {} : { run: detachedId }),
        },
      ),
    );
    if (end === undefined) {
      return stoppedWhileWaiting(runtime, say, watching);
    }
    switch (end.kind) {
      case 'done':
        return await lastLine(runtime, reporting, `DONE ${end.summary}`, EXIT.ok);
      case 'failed':
        return await lastLine(runtime, reporting, `FAILED ${end.reason}`, EXIT.failed);
      case 'refused':
        throw new RefusedError(end.reason);
      case 'withdrawn':
        throw new WithdrawnError(end.reason);
      case 'waiting':
        return await lastLine(runtime, reporting, `WAITING ${end.reason}`, EXIT.waiting);
    }
  } catch (error) {
    // A merge refused, or one that broke, ends with no last line of its own; a detached run's session hears why.
    await reportError(reporting, error);
    throw error;
  } finally {
    watching.close();
  }
}

/** Prints the merge's last line and tells a detached run's session of it. */
async function lastLine(runtime: CliRuntime, reporting: Reporting, line: string, code: ExitCode): Promise<ExitCode> {
  runtime.out.stdout(line);
  await reporting.ended(line);
  return code;
}
