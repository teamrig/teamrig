import { KIT_NAME } from '../../core/home.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { postLine } from '../../inbox/inbox.ts';
import { formatClocks } from '../../sync/clock.ts';
import { assignReply, owedReplies, replyRowText } from '../../sync/replies.ts';
import { noPositionals, onePositional, requiredFlag, type ParsedArgs } from '../args.ts';
import { fileLockOf } from '../file-locks.ts';
import { githubState } from '../github-state.ts';
import { callerOf } from '../inputs.ts';
import { openTeamKit, requireConfig, rosterOf, sessionIdOf, teamZone } from '../kit.ts';
import { readReplies } from '../replies-state.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { inboxDepsOf } from './inbox.ts';

/**
 * `replies [--all]`: the replies the caller owes on the team's trackers, apart from its task list, by when each falls
 * due; `--all` every session's (the lead's view). Reads the replies file the sync keeps; writes nothing.
 */
export async function replies(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const all = args.switches.has('all');
  const session = all ? undefined : sessionIdOf(await rosterOf(runtime, kit, config), callerOf(args.flags, runtime.env));
  const now = runtime.clock.now();
  const rows = owedReplies(await readReplies(runtime.files, kit.paths), session, now, config.replies.targetHours);
  if (rows.length === 0) {
    runtime.out.stdout(`NO REPLIES OWED ${session === undefined ? 'by the team' : `by ${session}`}: no thread waits on an answer of ours`);
    return EXIT.ok;
  }
  const zone = teamZone(config, runtime);
  runtime.out.stdout(`REPLIES OWED ${rows.length} ${session === undefined ? 'by the team' : `by ${session}`}, first due first:`);
  for (const row of rows) {
    runtime.out.stdout(`  ${replyRowText(row, now, zone)}`);
  }
  return EXIT.ok;
}

/**
 * `replies assign <ref> --to <session>`: the session that answers this wait in place of its routed owner, until the
 * wait ends (our answer in words); the session given its routed owner back clears it. Written under the sync's lock,
 * so a sync running meanwhile neither loses nor undoes it; the assignee gets one unwoken inbox line. Refuses a ref no
 * clock runs on and a session outside the roster.
 */
export async function assign(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const ref = onePositional(args, 'ref');
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'write');
  const roster = await rosterOf(runtime, kit, config);
  const caller = sessionIdOf(roster, callerOf(args.flags, runtime.env));
  const to = sessionIdOf(roster, requiredFlag(args.flags, 'to'));
  const assigned = await fileLockOf(runtime, githubState(kit.paths).syncLock, config.lock).run(async () => {
    const after = assignReply(await readReplies(runtime.files, kit.paths), ref, to);
    if (after !== undefined) {
      await runtime.files.write(kit.paths.replies, formatClocks(after));
    }
    return after?.get(ref);
  });
  if (assigned === undefined) {
    throw new RefusedError(`no thread ${ref} waits on an answer of ours; ${KIT_NAME} replies --all lists the refs that do`);
  }
  const back = assigned.assignedTo === '';
  runtime.out.stdout(back ? `ASSIGNED ${ref} back to ${to}, its routed owner, until this wait ends` : `ASSIGNED ${ref} to ${to} in place of ${assigned.owner}, until this wait ends`);
  if (to !== caller) {
    const text = `${caller} assigned you the answer ${ref} waits on (${assigned.kind}); ${KIT_NAME} replies lists it with its due time`;
    const problem = await postLine(inboxDepsOf(runtime, kit.paths).inboxes, new SecretScanner(config.register.secretPatterns), { to, from: caller, text, now: new Date(runtime.clock.now()) });
    if (problem !== undefined) {
      runtime.out.stdout(`INBOX ${to}: not posted: ${problem}`);
    }
  }
  return EXIT.ok;
}
