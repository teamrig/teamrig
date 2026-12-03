import { KIT_NAME } from '../../core/home.ts';
import type { AdminRoleRead } from '../../issues/admin-role.ts';
import { clearAdminRole, readAdminRole, setAdminRole, type AdminRoleStore } from '../../issues/admin-store.ts';
import { refuseUnlessPerson } from '../agent-run.ts';
import { noPositionals, onePositional, type ParsedArgs } from '../args.ts';
import { sessionIdOf } from '../kit.ts';
import { proveOwnerAct, proveRefusalText, teamProofState } from '../owner-proof-act.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { openTeam, type Team } from './register-team.ts';

/** The word `owner issue-admin` takes for "no session": a session id is never it (a roster lookup refuses it). */
export const NO_ADMIN = 'none';

/** The team's role store, over the runtime's files and credential store. */
export function adminStoreOf(runtime: Pick<CliRuntime, 'files' | 'credentials' | 'keys'>, team: Pick<Team, 'paths'>): AdminRoleStore {
  return { files: runtime.files, credentials: runtime.credentials, keeper: runtime.keys.keeper, teamHome: team.paths.home, team: team.paths.team };
}

/** The words of `owner issue-admin` the owner's key signs. */
export function issueAdminAct(named: string): readonly string[] {
  return ['owner', 'issue-admin', named];
}

/** The one line that says what a role read holds. */
export function adminLine(read: AdminRoleRead, team: string): string {
  switch (read.kind) {
    case 'admin':
      return `ADMIN ${read.role.session} is the issue admin of team ${team}, set ${read.role.setAt}`;
    case 'none':
      return `NONE team ${team} has no issue admin: each session acts only on its own issues, pull requests and branches`;
    case 'broken':
      return `BROKEN ${read.reason}; no session is admin until the owner runs ${KIT_NAME} owner issue-admin <session> again`;
  }
}

/**
 * The owner's proof of this set, once the owner enrolled a key (owner.proof): the act is `owner issue-admin <named>`.
 * Proved before anything is written, so a proof declined or not made leaves the role as it was.
 */
async function proveSet(runtime: CliRuntime, team: Team, named: string): Promise<void> {
  const state = await teamProofState(runtime, team.paths, team.config);
  const outcome = await proveOwnerAct(runtime, team.paths, team.config, state, { team: team.paths.team, act: issueAdminAct(named), commit: null, cardDigest: null });
  if (outcome.kind === 'refused') {
    throw new RefusedError(`${proveRefusalText(outcome.refusal)}; the issue admin role is as it was`);
  }
}

/**
 * `owner issue-admin <session|none>` (T2705): the owner names the one session of the team that may close, comment on
 * and delete any issue, pull request or branch of the team's repositories; every other session acts only on its own.
 * It saves a fresh key in the credential store and writes the role file signed by it, so no session can name itself
 * by editing the file. `none` removes the role. Who may manage the team's issues is a permission, so it is refused in
 * any run but the person's own (refuseUnlessPerson), and, once the owner enrolled a key, needs that key's proof. Exit
 * 1 when the key could not be saved (the role stays as it was).
 */
export async function ownerIssueAdmin(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  refuseUnlessPerson(
    runtime,
    `${KIT_NAME} owner issue-admin`,
    (mark) =>
      `${KIT_NAME} owner issue-admin acts as the owner, so it is refused where an agent runs it (${mark} is set: an agent's tool call, a script it runs or a hook); the owner types it in their own terminal`,
  );
  const named = onePositional(args, '<session|none>');
  const team = await openTeam(runtime, 'write');
  const store = adminStoreOf(runtime, team);
  const name = team.paths.team;
  const session = named === NO_ADMIN ? NO_ADMIN : sessionIdOf(team.roster, named);
  await proveSet(runtime, team, session);
  if (session === NO_ADMIN) {
    const had = await clearAdminRole(store);
    runtime.out.stdout(had ? `CLEARED team ${name} has no issue admin now` : `NONE team ${name} had no issue admin; nothing changed`);
    return EXIT.ok;
  }
  const saved = await setAdminRole(store, session, new Date(runtime.clock.now()).toISOString());
  if (saved.kind === 'failed') {
    runtime.out.stdout(`FAILED the issue admin key was not saved: ${saved.reason}; the role is as it was`);
    return EXIT.failed;
  }
  runtime.out.stdout(
    `SET ${session} is the issue admin of team ${name}: it may close, comment on and delete any issue, pull request or branch of the team's repositories; every other session only its own`,
  );
  return EXIT.ok;
}

/** `issue admin` (T2705): prints the team's issue admin, none, or why the role reads broken (then no session is admin). */
export async function issueAdmin(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const team = await openTeam(runtime, 'read');
  runtime.out.stdout(adminLine(await readAdminRole(adminStoreOf(runtime, team)), team.paths.team));
  return EXIT.ok;
}
