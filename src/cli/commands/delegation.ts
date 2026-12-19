import { resolve } from 'node:path';
import { LeadTree } from '../../config/lead-tree.ts';
import type { Roster } from '../../config/roster.ts';
import type { KitConfig } from '../../config/types.ts';
import { KIT_NAME, type TeamPaths } from '../../core/home.ts';
import { localPath } from '../../core/local-path.ts';
import { printable } from '../../core/printable.ts';
import type { TimeZone } from '../../core/zone.ts';
import {
  activeDelegations,
  CLASS_PATTERN,
  EVIDENCE_NAME,
  foldDelegations,
  grantProblem,
  LEAD_ROLE,
  latestUntil,
  type ClassDelegation,
  type DelegationFold,
  type DelegationRules,
  type Grant,
  type Revoke,
} from '../../delegations/log.ts';
import { grantAct } from '../../delegations/owner-act.ts';
import { DelegationLog, sha256Of, type GrantCheck } from '../../delegations/store.ts';
import { refuseUnlessPerson } from '../agent-run.ts';
import { onePositional, requiredFlag, UsageError, type ParsedArgs } from '../args.ts';
import { fileLockOf } from '../file-locks.ts';
import { listOf } from '../inputs.ts';
import { sessionIdOf, teamZone } from '../kit.ts';
import { grantOwnerCheck } from '../delegation-owner-check.ts';
import { ownerProofReader, proveOwnerAct, proveRefusalText, teamProofState } from '../owner-proof-act.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { openTeam, type Team } from './register-team.ts';

/** The trial a grant gets when the owner names none: its first uses wait this long for the owner's veto (design T2743). */
export const DEFAULT_TRIAL_USES = 3;
export const DEFAULT_VETO_HOURS = 24;

const DAY_TEXT = /^\d{4}-\d{2}-\d{2}$/;

/**
 * What a grant is checked against, for the caller's team: `to` names the lead by role, or a session (by id or name)
 * that leads others.
 */
export function delegationRules(config: KitConfig, team: Pick<Team, 'roster' | 'zone'>): DelegationRules {
  const tree = new LeadTree(config);
  return {
    ownerGates: config.ownerGates,
    securityGates: config.securityGates,
    ownerSource: config.register.ownerSource,
    zone: team.zone,
    delegateOf: (to) => {
      if (to === LEAD_ROLE) {
        return config.roles.lead;
      }
      const found = team.roster.lookup(to);
      return found.ok && tree.isLeader(found.id) ? found.id : undefined;
    },
  };
}

function logAt(runtime: CliRuntime, paths: TeamPaths, config: KitConfig): DelegationLog {
  const ports = { files: runtime.files, fileBytes: runtime.fileBytes, mutex: fileLockOf(runtime, paths.delegationsLock, config.lock) };
  return new DelegationLog(ports, paths.delegations);
}

function logOf(runtime: CliRuntime, team: Team): DelegationLog {
  return logAt(runtime, team.paths, team.config);
}

/** The owner-proof check every read of the log makes on each active grant (T7417). */
function grantCheckAt(runtime: CliRuntime, paths: TeamPaths, config: KitConfig): GrantCheck {
  return grantOwnerCheck({ team: paths.team, state: () => teamProofState(runtime, paths, config), reads: ownerProofReader(runtime, paths, config) });
}

/**
 * Whether the owner holds a class delegated now, for the rules a session or a helper starts with (rules 6 and 11). A
 * log that cannot be read counts as none, as a suspended one does, so the rules then say the owner approves: the side
 * that fails closed.
 */
export async function ownerDelegatesNow(runtime: CliRuntime, paths: TeamPaths, config: KitConfig, roster: Roster): Promise<boolean> {
  const rules = delegationRules(config, { roster, zone: teamZone(config, runtime) });
  try {
    return activeDelegations(await logAt(runtime, paths, config).read(rules, new Date(runtime.clock.now()), grantCheckAt(runtime, paths, config))).length > 0;
  } catch {
    return false;
  }
}

/**
 * Refuses a grant, revoke or veto anywhere but the owner's own terminal (design T2743, security C1): where any AI
 * CLI's agent runs it (a host's agent mark set: its tool call, a script it runs, a hook), on a host that tells no
 * agent's run from the person's, and wherever stdin or stdout is not a terminal, since a same-user process can unset
 * a mark but rarely holds a terminal. Neither is a boundary against a process running as the owner; the read-time
 * checks and the daily list are what make such a write show.
 */
export function refuseUnlessOwnerAtTerminal(runtime: CliRuntime, action: string): void {
  refuseUnlessPerson(
    runtime,
    `${KIT_NAME} delegation ${action}`,
    (mark) => `${KIT_NAME} delegation ${action} acts as the owner, so it is refused where an agent runs it (${mark} is set: an agent's tool call, a script it runs or a hook); the owner types it in a terminal of their own`,
  );
  if (!runtime.interactive) {
    throw new RefusedError(`${KIT_NAME} delegation ${action} acts as the owner, so it runs only typed at a terminal: its input and output must both be one, not a pipe, a file or a script's`);
  }
}

function classOf(args: ParsedArgs): string {
  const name = onePositional(args, 'class');
  if (!CLASS_PATTERN.test(name)) {
    throw new UsageError(`class "${name}" is not lowercase words joined by hyphens (at most 40 characters)`);
  }
  return name;
}

function countOf(args: ParsedArgs, flag: string, fallback: number, least: number): number {
  const text = args.flags.get(flag);
  if (text === undefined) {
    return fallback;
  }
  const value = Number(text);
  if (!Number.isInteger(value) || value < least) {
    throw new UsageError(`--${flag} "${text}" is not a whole number of at least ${least}`);
  }
  return value;
}

/**
 * Refuses a log whose fold suspended every delegation: a write would not lift it, the owner's hand fix does. Text
 * read from the log prints through `printable` here and in the list, as a hand-written line may carry terminal
 * escapes or bidi marks to the owner's terminal or an agent's tool result (security F4).
 */
function refuseSuspended(fold: DelegationFold, path: string): void {
  if (fold.suspended !== undefined) {
    throw new RefusedError(`every delegation is suspended, ${printable(fold.suspended)} of ${path}: fix or move that file by hand, then run this again`);
  }
}

/**
 * `delegation grant <class> --gate "<owner gate>" --conditions <file> --until <YYYY-MM-DD> --evidence a,b,c [--to lead]
 * [--trial-uses 3] [--veto-hours 24]`: the owner lets a leader approve one named class of an owner gate in their place,
 * under the conditions doc, pinned by its sha256, until the day given (at most 90 days off). Granting a class again
 * renews it. Refused unless typed by the owner at a terminal. With an owner key enrolled the key signs the grant
 * (grantAct) and the line carries its proof, which every read checks again; a declined or failed signature writes
 * nothing.
 */
export async function delegationGrant(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  refuseUnlessOwnerAtTerminal(runtime, 'grant');
  const name = classOf(args);
  const gate = requiredFlag(args.flags, 'gate');
  const until = requiredFlag(args.flags, 'until');
  if (!DAY_TEXT.test(until)) {
    throw new UsageError(`--until "${until}" is not a day: write YYYY-MM-DD`);
  }
  const evidence = listOf('--evidence', requiredFlag(args.flags, 'evidence'));
  const badName = evidence.find((item) => !EVIDENCE_NAME.test(item));
  if (badName !== undefined) {
    throw new UsageError(`--evidence "${badName}" is not a lowercase name (archive, dry-run, parity)`);
  }
  const team = await openTeam(runtime, 'write');
  const rules = delegationRules(team.config, team);
  const typedTo = args.flags.get('to') ?? LEAD_ROLE;
  const to = typedTo === LEAD_ROLE ? LEAD_ROLE : sessionIdOf(team.roster, typedTo);
  const conditions = resolve(runtime.cwd, requiredFlag(args.flags, 'conditions'));
  if (localPath(conditions) === undefined) {
    throw new RefusedError(`--conditions ${printable(conditions)} is no local absolute path: keep the conditions doc on this machine, not on a share or a device`);
  }
  const sha256 = await sha256Of(runtime.fileBytes, conditions);
  if (sha256 === null) {
    throw new RefusedError(`no conditions doc at ${conditions}: write the conditions the delegate approves under first`);
  }
  const now = new Date(runtime.clock.now());
  const today = team.zone.day(now);
  const latest = latestUntil(now, team.zone);
  if (until < today || until > latest) {
    throw new RefusedError(`--until ${until} is not between today (${today}) and ${latest}, 90 days off: a grant ends on its own, and granting again renews it`);
  }
  const grant: Grant = {
    kind: 'grant',
    class: name,
    gate,
    to,
    conditions,
    sha256,
    until,
    evidence,
    trialUses: countOf(args, 'trial-uses', DEFAULT_TRIAL_USES, 0),
    vetoHours: countOf(args, 'veto-hours', DEFAULT_VETO_HOURS, 1),
    by: team.config.register.ownerSource,
    at: now.toISOString(),
  };
  const problem = grantProblem(grant, rules, now);
  if (problem !== undefined) {
    throw new RefusedError(`no grant of ${name}: ${printable(problem)}${problem.startsWith('gate') ? ` (the owner gates: ${team.config.ownerGates.join('; ')})` : ''}`);
  }
  // The key is asked outside the log's lock, as the owner may take long; the suspended check runs again under it.
  const state = await teamProofState(runtime, team.paths, team.config);
  const outcome = await proveOwnerAct(runtime, team.paths, team.config, state, grantAct(team.paths.team, grant));
  if (outcome.kind === 'refused') {
    throw new RefusedError(`no grant of ${name}: ${proveRefusalText(outcome.refusal)}`);
  }
  const record: Grant = outcome.kind === 'proved' ? { ...grant, ownerProof: outcome.record } : grant;
  const log = logOf(runtime, team);
  await log.append(record, (current) => refuseSuspended(foldDelegations(current, rules, now), log.path));
  const delegate = rules.delegateOf(to) ?? to;
  const nameOf = team.roster.nameOf(delegate) ?? delegate;
  const signed = outcome.kind === 'proved' ? "signed by the owner's key" : 'no owner key is enrolled, so no key signed it';
  runtime.out.stdout(
    `GRANTED ${name}: ${nameOf} approves "${gate}" for this class in your place until ${until}, under ${conditions} (sha256 ${sha256.slice(0, 12)}); ` +
      `each use carries ${evidence.join(', ')}; the first ${grant.trialUses} wait ${grant.vetoHours} h for your veto. An edit of the doc suspends it; ${KIT_NAME} delegation revoke ${name} ends it at once; ${signed}`,
  );
  return EXIT.ok;
}

/**
 * `delegation revoke <class> [--note ".."]`: the owner ends a grant at once. Refused unless typed by the owner at a
 * terminal. It asks no owner key, even with one enrolled: a revoke only takes approval back to the owner, so a forged
 * one narrows what a delegate may do and never widens it.
 */
export async function delegationRevoke(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  refuseUnlessOwnerAtTerminal(runtime, 'revoke');
  const name = classOf(args);
  const team = await openTeam(runtime, 'write');
  const rules = delegationRules(team.config, team);
  const now = new Date(runtime.clock.now());
  const note = args.flags.get('note');
  const revoke: Revoke = { kind: 'revoke', class: name, by: team.config.register.ownerSource, at: now.toISOString(), ...(note === undefined || note === '' ? {} : { note }) };
  const log = logOf(runtime, team);
  await log.append(revoke, (current) => {
    const held = foldDelegations(current, rules, now).classes.find((entry) => entry.class === name);
    if (held === undefined) {
      throw new RefusedError(`no grant of ${name} to revoke; ${KIT_NAME} delegation list shows each class`);
    }
    if (held.status === 'revoked') {
      throw new RefusedError(`${name} is revoked already (${printable(held.reason ?? '')})`);
    }
  });
  runtime.out.stdout(`REVOKED ${name}: from now only you approve it again`);
  return EXIT.ok;
}

function classLine(entry: ClassDelegation, nameOf: (id: string) => string, zone: TimeZone): string {
  const { grant } = entry;
  const delegate = entry.delegate === undefined ? grant.to : nameOf(entry.delegate);
  const status = entry.status.toUpperCase();
  const why = entry.reason === undefined ? '' : ` (${entry.reason})`;
  return printable(
    `${status} ${grant.class}${why}: ${delegate} approves "${grant.gate}" until ${grant.until}, granted ${zone.minute(new Date(grant.at))}; ` +
    `conditions ${grant.conditions} (sha256 ${grant.sha256.slice(0, 12)}); evidence ${grant.evidence.join(', ')}; the first ${grant.trialUses} use(s) wait ${grant.vetoHours} h for a veto`
  );
}

/** `delegation list`: each class the owner ever granted, the latest grant of each and where it stands. */
export async function delegationList(_args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const team = await openTeam(runtime, 'read');
  const log = logOf(runtime, team);
  const fold = await log.read(delegationRules(team.config, team), new Date(runtime.clock.now()), grantCheckAt(runtime, team.paths, team.config));
  if (fold.suspended !== undefined) {
    runtime.out.stdout(`SUSPENDED every delegation: ${printable(fold.suspended)} of ${log.path}; the owner fixes or moves that file by hand`);
  }
  if (fold.classes.length === 0 && fold.suspended === undefined) {
    runtime.out.stdout(`NONE the owner delegated nothing; the owner grants a class with ${KIT_NAME} delegation grant`);
    return EXIT.ok;
  }
  const nameOf = (id: string): string => team.roster.nameOf(id) ?? id;
  for (const entry of fold.classes) {
    runtime.out.stdout(classLine(entry, nameOf, team.zone));
  }
  return EXIT.ok;
}
