import { roleHolderOf } from '../../config/roster.ts';
import { formatAddress, type SessionAddress } from '../../core/address.ts';
import { errorMessage } from '../../core/guards.ts';
import type { TimeZone } from '../../core/zone.ts';
import type { Rotation } from '../../hooks/secret-redact.ts';
import type { HookEvent } from '../../ports/host/index.ts';
import type { Task } from '../../register/fold.ts';
import { ACTIVE_STATUSES } from '../../register/model.ts';
import type { AddInput } from '../../register/policy.ts';
import type { TasksElsewhere } from '../../register/tree.ts';
import { filedToday, SecretIncidentLog, type SecretIncident, type SeenBy } from '../../secret-guard/incidents.ts';
import { taskRefOf } from '../inputs.ts';
import { teamZone } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import { sessionScopeOf, teamScopeOf, type TeamScope } from './hook-input.ts';
import { teamOf, tellAssigned } from './register-team.ts';
import { askTeam, treeCallerOf } from './team-ask.ts';
import { fileLockOf } from '../file-locks.ts';

/** What a tool's result held: the tool, and each kind of secret found, by its shape's description. */
export interface Leak {
  readonly tool: string;
  readonly kinds: readonly string[];
  /** The accounts each kind's secrets belong to, by kind (see `Redaction.accounts`); a kind with none is absent. */
  readonly accounts: ReadonlyMap<string, readonly string[]>;
  /** The kinds every hit of which was taken for a test fixture (T5803): logged as such, with no task filed. */
  readonly fixtures: ReadonlySet<string>;
  /**
   * Whether a leak whose session is not known gets a task from the team's lead: true for a tool's result, which a model
   * asked for; false for a command's own output, which may be a person's at a terminal, so its line asks for the
   * rotation instead.
   */
  readonly fileUnknown: boolean;
}

/** How long the redactor waits for another tab's rotation filing: the hook's time is limited, and its redaction must not wait on this. */
const LOCK_WAIT_MS = 3_000;

const every = (leak: Leak, problem: string): readonly Rotation[] => leak.kinds.map((kind) => ({ kind, problem }));

/**
 * Has each kind of secret a tool's result held rotated (T1369 R8): one register task for the team's security reviewer,
 * else its lead, per kind, session and day on the team's clock, and one line per kind in the team's incident log, with
 * the call that showed it (its id, the session's transcript and a helper's id) and the accounts a URL's credentials
 * named, which the task names too; never the value. A reviewer of a team
 * above (`<team>/<id>`) gets the task in that team's register, as an ask of the session's. A kind its session was given
 * a task for that day names that task again while it is still active; a closed one (a false positive, say) gets a new
 * task, so a real leak later that day is never folded into a task no one works (T1545). A tab whose session is not known
 * (a pane that is no member) has its task filed by the team's lead, one per kind, conversation and day, which names the
 * tool, the kind and the call, and leaves the accounts to the log, as they are read from the result; with
 * `leak.fileUnknown` off it is that kind's problem instead. Nothing here throws: a filing
 * that fails is that kind's problem, and the redaction is sent either way.
 */
export async function fileRotations(runtime: CliRuntime, event: HookEvent, leak: Leak): Promise<readonly Rotation[]> {
  try {
    const team = await teamScopeOf(runtime, event.cwd);
    if (team === undefined) {
      return every(leak, "the tab's team has no loaded config");
    }
    const session = (await sessionScopeOf(runtime, team, event.session))?.id;
    const lock = fileLockOf(runtime, team.kit.paths.secretIncidentsLock, { ...team.config.lock, waitMs: LOCK_WAIT_MS });
    return await lock.run(() => rotateEach(runtime, team, session, callOf(event), leak));
  } catch (error) {
    return every(leak, errorMessage(error));
  }
}

/** The call whose result held the leak, as the hook's event names it, for the incident log (T1545). */
type Call = Pick<SecretIncident, 'toolUseId' | 'transcript' | 'agent'>;

function callOf(event: HookEvent): Call {
  const toolUseId = event.call?.id;
  const { transcript } = event;
  const agent = event.helper?.id;
  return { ...(toolUseId === undefined ? {} : { toolUseId }), ...(transcript === undefined ? {} : { transcript }), ...(agent === undefined ? {} : { agent }) };
}

async function rotateEach(runtime: CliRuntime, team: TeamScope, session: string | undefined, call: Call, leak: Leak): Promise<readonly Rotation[]> {
  const log = new SecretIncidentLog(runtime.files, team.kit.paths.secretIncidents);
  const { incidents } = await log.read();
  const now = new Date(runtime.clock.now());
  const zone = teamZone(team.config, runtime);
  const rotations: Rotation[] = [];
  for (const kind of leak.kinds) {
    const accounts = leak.accounts.get(kind);
    const named = accounts === undefined ? {} : { accounts };
    const rotation: Rotation = leak.fixtures.has(kind)
      ? { kind, fixture: true }
      : session === undefined && !leak.fileUnknown
        ? { kind, problem: "this tab's session is not known" }
        : await rotationOf(runtime, team, { by: session === undefined ? { transcript: call.transcript, callId: call.toolUseId } : { session }, tool: leak.tool, kind, ...named }, incidents, zone);
    rotations.push(rotation);
    const outcome = 'task' in rotation ? { task: rotation.task } : 'fixture' in rotation ? { fixture: true as const } : {};
    const incident: SecretIncident = { at: now.toISOString(), ...(session === undefined ? {} : { session }), tool: leak.tool, ...call, kind, ...named, ...outcome };
    // The task is filed either way; with its line lost, the kind's next incident that day files again. The register
    // refuses that one as a copy only when an open task has its title. A title for a tab whose session is not known
    // names the call, so each such call then gets a task of its own.
    await log.append(incident).catch(() => undefined);
  }
  return rotations;
}

/** A tab whose session is not known, and the id of its call that showed the secret, by which its task names it. */
interface UnknownTab {
  readonly session?: undefined;
  readonly transcript: string | undefined;
  readonly callId: string | undefined;
}

interface Sighting {
  readonly by: Extract<SeenBy, { readonly session: string }> | UnknownTab;
  readonly tool: string;
  readonly kind: string;
  /** Whose secrets they were (`login app at github.com`); absent for a kind that names none. */
  readonly accounts?: readonly string[];
}

async function rotationOf(runtime: CliRuntime, team: TeamScope, sighting: Sighting, incidents: readonly SecretIncident[], zone: TimeZone): Promise<Rotation> {
  const { kind } = sighting;
  const now = new Date(runtime.clock.now());
  const filed = filedToday(incidents, kind, sighting.by, now, zone);
  try {
    if (filed !== undefined && (await stillActive(runtime, team, filed))) {
      return { kind, task: filed };
    }
    const reviewer = roleHolderOf(team.config.roles, 'securityReviewer', team.kit.paths.team) ?? { team: team.kit.paths.team, id: team.config.roles.lead };
    return await fileRotation(runtime, team, reviewer, sighting, inputOf(sighting, zone.day(now), team.config.register.maxTitle));
  } catch (error) {
    return { kind, problem: errorMessage(error) };
  }
}

/**
 * Whether the task a kind was given, `T12` in the team's register or `web/T12` in another of its tree, is still open,
 * in progress, waiting or verifying; a task the named register no longer holds is not. The tree's other registers are
 * read outright: the register's own tasks need not wait on any of them.
 */
async function stillActive(runtime: CliRuntime, team: TeamScope, filed: string): Promise<boolean> {
  const ref = taskRefOf(filed);
  const { register } = await teamOf(runtime, team.kit, 'read');
  const held = ref.team === undefined ? (await register.snapshot()).state.tasks.get(ref.id) : heldBy(await register.elsewhere(), ref.team, ref.id);
  return held !== undefined && ACTIVE_STATUSES.includes(held.status);
}

function heldBy(elsewhere: TasksElsewhere, holder: string, id: string): Task | undefined {
  const found = elsewhere.get(id);
  return found?.team === holder ? found.task : undefined;
}

type RotationInput = Omit<AddInput, 'owner' | 'source'>;

function inputOf({ by, tool, kind, accounts }: Sighting, day: string, maxTitle: number): RotationInput {
  return by.session === undefined ? unknownTabInput(by, tool, kind, day, maxTitle) : rotationInput({ session: by.session, tool, kind, accounts }, day, maxTitle);
}

/** A tool's name or a call's id as a host writes one; any other text is left out of a task. */
const PLAIN_NAME = /^[\w.:-]{1,128}$/;

const resultOf = (tool: string): string => (PLAIN_NAME.test(tool) ? `a ${tool} result` : "a tool's result");

/** The first of the titles, the one that says most first, that the team's limit allows. */
const titleOf = (titles: readonly string[], day: string, maxTitle: number): string => titles.find((title) => title.length <= maxTitle) ?? `Rotate a secret, ${day}`;

/**
 * The task for a tab whose session is not known: the tool, the kind, the call's id and the day, and nothing read from
 * the result, its accounts included, as no one of the team saw what that tab ran. The call's id keeps two tabs' tasks
 * from being refused as copies; the shorter titles keep it as long as they can.
 */
function unknownTabInput(tab: UnknownTab, tool: string, kind: string, day: string, maxTitle: number): RotationInput {
  const from = resultOf(tool);
  const call = tab.callId !== undefined && PLAIN_NAME.test(tab.callId) ? tab.callId : undefined;
  const when = `on ${day}${call === undefined ? '' : ` (call ${call})`}`;
  const titles = [`Rotate the ${kind} ${from} showed a pane with no team session ${when}`, `Rotate the ${kind} shown ${when}`, `Rotate a secret shown ${when}`];
  return {
    title: titleOf(titles, day, maxTitle),
    description: `The secret redactor found a ${kind} in ${from} of a pane whose team session is not known${call === undefined ? '' : `, call ${call},`} and replaced it before the model saw it. Treat it as leaked: rotate it where it was issued, then close this task. The team's secret incident log names the time, kind, tool, call and transcript, and the accounts of a URL's credentials; no log holds the value. The team's lead is the source only because the pane has no session of its own.`,
    priority: 1,
  };
}

/**
 * The task: what leaked where and on which day, with whose accounts, in plain words, and never the value or a file's
 * path. The day keeps a later day's task from being refused as a copy of an earlier one still open. The title leaves
 * out a tool's name too long for it, and the description keeps it. The tool goes before the kind does, so the tasks of
 * two kinds in one result keep titles of their own.
 */
function rotationInput(sighting: { readonly session: string; readonly tool: string; readonly kind: string; readonly accounts: readonly string[] | undefined }, day: string, maxTitle: number): RotationInput {
  const { session, tool, kind, accounts } = sighting;
  const from = resultOf(tool);
  const titles = [`Rotate the ${kind} ${from} showed ${session} on ${day}`, `Rotate the ${kind} shown to ${session} on ${day}`, `Rotate the secret ${from} showed ${session} on ${day}`, `Rotate a secret shown to ${session} on ${day}`];
  const whose = accounts === undefined ? '' : ` (${accounts.join('; ')})`;
  return {
    title: titleOf(titles, day, maxTitle),
    description: `The secret redactor found a ${kind}${whose} in ${from} of session ${session} and replaced it before the model saw it. Treat it as leaked: rotate it where it was issued, then close this task. The team's secret incident log names the kind, accounts, session, tool and call; no log holds the value.`,
    priority: 1,
  };
}

async function fileRotation(runtime: CliRuntime, team: TeamScope, reviewer: SessionAddress, { kind, by }: Sighting, input: RotationInput): Promise<Rotation> {
  const writer = by.session ?? team.config.roles.lead;
  const own = team.kit.paths.team;
  if (reviewer.team !== own) {
    const caller = await treeCallerOf(runtime, own, writer, reviewer.team);
    const { verdict } = await askTeam(runtime, caller, { asked: reviewer.team, owner: reviewer.id }, input);
    return verdict.ok ? { kind, task: formatAddress({ team: reviewer.team, id: verdict.value.task.id }) } : { kind, problem: verdict.error };
  }
  const written = await teamOf(runtime, team.kit, 'write');
  const verdict = await written.register.add(writer, { ...input, owner: reviewer.id, source: writer });
  if (!verdict.ok) {
    return { kind, problem: verdict.error };
  }
  const { task } = verdict.value;
  // The lead is told of a task filed in its name too: nothing else shows it that an unknown tab's leak is its to rotate.
  if (task.owner !== by.session) {
    await tellAssigned(runtime, written, writer, task);
  }
  return { kind, task: task.id };
}
