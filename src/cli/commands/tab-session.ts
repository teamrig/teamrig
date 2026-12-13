import type { Roster } from '../../config/roster.ts';
import { resolveTeam } from '../../core/team.ts';
import type { ParsedArgs } from '../args.ts';
import { identityOf } from '../host.ts';
import { sessionRef } from '../inputs.ts';
import { openKit, rosterOf, sessionIdOf, teamFolders, type Kit } from '../kit.ts';
import { RefusedError, type CliRuntime } from '../runtime.ts';
import { loadTree } from '../tree.ts';
import { envSession, markedSessionOf } from './hook-input.ts';

/**
 * The session a command runs as: `--session` or `$TEAMRIG_SESSION`, else the session this Claude Code tab is bound
 * to; undefined when neither names one. A tab bound to a session runs only as that session, so naming another one
 * there is refused; `own` says what a session does only as itself, such as `withdraws only its own steps`.
 */
export async function tabSessionOf(args: ParsedArgs, runtime: CliRuntime, kit: Kit, roster: Roster, own: string): Promise<string | undefined> {
  const named = args.flags.get('session') ?? envSession(runtime);
  const bound = await markedSessionOf(runtime, kit, roster, identityOf(runtime).sessionId ?? null);
  if (named === undefined) {
    return bound;
  }
  const session = sessionIdOf(roster, sessionRef('--session', named));
  if (bound !== undefined && bound !== session) {
    throw new RefusedError(`this tab is ${bound}'s: a session ${own}, not ${session}'s`);
  }
  return session;
}

/**
 * Refuses a write that names, by `--session` or `$TEAMRIG_SESSION`, a session other than the one this Claude Code tab
 * is bound to (T3082), so a session's writes, its approvals and audits too, carry its own name. run.ts calls it for
 * every write before the command loads, so no command can miss it. It checks nothing outside a Claude Code tab (the
 * host tells no session id: the owner's own shell), in a tab bound to no session yet in any team of the kit home (a tab
 * bound in another team writes in this one as none of its sessions, T3127), or where no team is found or
 * its config does not load: a command that needs the team refuses those itself. It rests on the tab's binding.
 */
export async function refuseAnotherTabSession(args: ParsedArgs, runtime: CliRuntime): Promise<void> {
  const named = args.flags.get('session') ?? envSession(runtime);
  const hostSession = identityOf(runtime).sessionId;
  if (named === undefined || hostSession === undefined) {
    return;
  }
  const found = await resolveTeam(runtime.files, runtime.env, teamFolders(runtime, [runtime.cwd]));
  if (found.kind !== 'team') {
    return;
  }
  const kit = await openKit(runtime, found.team);
  if (kit.load.status !== 'loaded') {
    return;
  }
  const roster = await rosterOf(runtime, kit, kit.load.config);
  const lookup = roster.lookup(sessionRef('--session', named));
  const session = lookup.ok ? lookup.id : named;
  const bound = await markedSessionOf(runtime, kit, roster, hostSession);
  if (bound !== undefined) {
    if (session !== bound) {
      throw new RefusedError(`this tab is ${bound}'s: a session runs teamrig's writes only as itself, not as ${session}`);
    }
    return;
  }
  const elsewhere = await bindingElsewhere(runtime, found.team, hostSession);
  if (elsewhere !== undefined) {
    throw new RefusedError(
      `this tab is ${elsewhere.team}'s ${elsewhere.session}: a session runs teamrig's writes only as itself, in its own team, not as ${found.team}'s ${session}`,
    );
  }
}

/**
 * The tab's binding in another team of the kit home, when `team`'s own marks name no session for it (T3127): the one
 * lookup both the write gate above and `inbox read`'s bind gate take, so a tab bound in one team neither writes nor
 * binds in another. Undefined when the tab is bound in `team`, whose own check then holds, or nowhere.
 */
export async function tabBoundInAnotherTeam(runtime: CliRuntime, team: string, kit: Kit, roster: Roster, hostSession: string): Promise<TabBinding | undefined> {
  if ((await markedSessionOf(runtime, kit, roster, hostSession)) !== undefined) {
    return undefined;
  }
  return bindingElsewhere(runtime, team, hostSession);
}

/** A tab's binding in one team of the kit home: the team, and its session's id there. */
export interface TabBinding {
  readonly team: string;
  readonly session: string;
}

/**
 * The tab's binding in a team of the kit home other than `resolved` (T3127): `$TEAMRIG_TEAM` or a project's pointer
 * picks a command's team, and each team keeps its own tab marks, so a tab bound in one team looked unbound in another
 * and wrote there as any of its sessions. Read in team name order; a team whose config does not load is left out, as
 * its marks name no session of a roster.
 */
async function bindingElsewhere(runtime: CliRuntime, resolved: string, hostSession: string): Promise<TabBinding | undefined> {
  const { teams } = await loadTree(runtime);
  for (const [team, { kit, roster }] of teams) {
    const session = team === resolved ? undefined : await markedSessionOf(runtime, kit, roster, hostSession);
    if (session !== undefined) {
      return { team, session };
    }
  }
  return undefined;
}
