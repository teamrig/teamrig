import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import type { ConfigWriter } from '../../config/config-lock.ts';
import { formatIssue } from '../../config/reader.ts';
import { EFFORT_LEVELS, isEffortLevel, isWorkKind, WORK_KINDS, type EffortLevel, type EffortPart, type KitConfig, type ModelPart, type PolicyRule, type WorkKind } from '../../config/types.ts';
import type { JsonRecord } from '../../core/guards.ts';
import { KIT_NAME } from '../../core/home.ts';
import { printable } from '../../core/printable.ts';
import { appendPolicyLog, type PolicyStore } from '../../model-range/policy-log.ts';
import { editRules, endsProblem, placeText, ruleText, type EditedRules, type RuleEdit, type RuleEnds, type RulePlace } from '../../model-range/rule-edit.ts';
import { newlyRefusedBand, type PolicyShowInput } from '../../model-range/show.ts';
import { readUserPolicy, userPolicyPath, userRulesIssues, writeUserRules } from '../../model-range/user-policy.ts';
import { refuseUnlessPerson } from '../agent-run.ts';
import { noPositionals, requiredFlag, UsageError, type Flags, type ParsedArgs } from '../args.ts';
import { fileLockOf } from '../file-locks.ts';
import { modelsIfKnown } from '../host.ts';
import { checkedNextConfig, checkedWholeConfig, configFileJson, configLockOf, openTeamKit, requireConfig, rosterOf, sessionIdOf, type Kit } from '../kit.ts';
import { proveOwnerAct, proveRefusalText, recordOwnerAct, teamProofState } from '../owner-proof-act.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';

/**
 * `policy set` (T391, slice P2b): changes one rule of the model and effort range, in the person's own file (--user) or
 * the team config (--project, or --area for one session). Only the human changes a range: --yes runs in the person's
 * own run alone, and once the owner has enrolled a key that key signs the change. Without --yes it shows the change, in
 * any run. Each change written adds one line to `<kit home>/policy-log.jsonl`, with its reason.
 */

/** The backup name of a config before `policy set` changed it; the person's own file has none, as the log holds the old rule. */
export const POLICY_SET_BACKUP_NAME = 'config.policy-set';

/** The lock in the kit home that the person's range file and the log of changes are written under. */
const POLICY_LOCK_NAME = 'policy.lock';

/** The reason is shown at the key prompt and kept in the log, so it stays one short line. */
export const MAX_REASON_LENGTH = 300;

/** What a write prints where no owner key is enrolled, so the person knows what alone held the change. */
export const POLICY_OFF_NOTE =
  "NOTE no owner key is enrolled (owner.proof), so only the check that no agent runs this command held the change; once the owner enrols one, policy set --yes takes that key's proof";

/** The flags that set an end; --clear goes with none of them. */
const END_FLAGS = ['model', 'model-usual', 'pin', 'effort', 'effort-usual'] as const;

/** One change as the command line asks it. */
export interface PolicyChange {
  readonly store: PolicyStore;
  readonly place: RulePlace;
  readonly edit: RuleEdit;
  readonly reason: string;
}

/** `low..high`, `low..` or `..high`: the ends a range flag gives. */
function rangeOf(flag: string, text: string): { readonly lowest?: string; readonly highest?: string } {
  const [lowest = '', highest = '', extra] = text.split('..').map((part) => part.trim());
  if (!text.includes('..') || extra !== undefined || (lowest === '' && highest === '')) {
    throw new UsageError(`--${flag} "${text}" is no range: write <lowest>..<highest>, <lowest>.. or ..<highest>`);
  }
  return { ...(lowest === '' ? {} : { lowest }), ...(highest === '' ? {} : { highest }) };
}

function effortOf(flag: string, text: string): EffortLevel {
  if (!isEffortLevel(text)) {
    throw new UsageError(`--${flag}: "${text}" is no effort level; one of: ${EFFORT_LEVELS.join(', ')}`);
  }
  return text;
}

function modelPartOf(flags: Flags): ModelPart {
  const range = flags.get('model');
  const usual = flags.get('model-usual');
  const pin = flags.get('pin');
  return { ...(range === undefined ? {} : rangeOf('model', range)), ...(usual === undefined ? {} : { usual }), ...(pin === undefined ? {} : { pin }) };
}

function effortPartOf(flags: Flags): EffortPart {
  const text = flags.get('effort');
  const range = text === undefined ? {} : rangeOf('effort', text);
  const usual = flags.get('effort-usual');
  return {
    ...(range.lowest === undefined ? {} : { lowest: effortOf('effort', range.lowest) }),
    ...(range.highest === undefined ? {} : { highest: effortOf('effort', range.highest) }),
    ...(usual === undefined ? {} : { usual: effortOf('effort-usual', usual) }),
  };
}

function editOf(args: ParsedArgs): RuleEdit {
  const given = END_FLAGS.filter((flag) => args.flags.has(flag));
  const names = END_FLAGS.map((flag) => `--${flag}`).join(', ');
  if (args.switches.has('clear')) {
    if (given.length > 0) throw new UsageError(`--clear removes the whole rule, so it goes without --${given.join(', --')}`);
    return { kind: 'clear' };
  }
  if (given.length === 0) throw new UsageError(`policy set needs an end to set (${names}), or --clear to remove the rule`);
  return { kind: 'set', ends: { model: modelPartOf(args.flags), effort: effortPartOf(args.flags) } };
}

function reasonOf(flags: Flags): string {
  const reason = requiredFlag(flags, 'reason').trim();
  if (reason === '') throw new UsageError('--reason is empty: say why the range changes');
  if (reason.length > MAX_REASON_LENGTH) throw new UsageError(`--reason has ${reason.length} characters, more than ${MAX_REASON_LENGTH}`);
  if (printable(reason) !== reason) throw new UsageError('--reason holds a line break or a character that does not show; write it as one plain line');
  return reason;
}

function kindOf(flags: Flags): WorkKind | undefined {
  const kind = flags.get('kind');
  if (kind !== undefined && !isWorkKind(kind)) throw new UsageError(`--kind: "${kind}" is no kind of work; one of: ${WORK_KINDS.join(', ')}`);
  return kind;
}

/** The change a line asks for; `areaOf` turns the session --area names into its id. */
async function changeOf(args: ParsedArgs, areaOf: (text: string) => Promise<string>): Promise<PolicyChange> {
  noPositionals(args);
  const areaText = args.flags.get('area');
  const scopes = [args.switches.has('user'), args.switches.has('project'), areaText !== undefined].filter(Boolean);
  if (scopes.length !== 1) {
    throw new UsageError('policy set needs exactly one of --user (your own range, every team), --project (this team) or --area <session>');
  }
  const kind = kindOf(args.flags);
  const edit = editOf(args);
  const reason = reasonOf(args.flags);
  const place = { ...(areaText === undefined ? {} : { area: await areaOf(areaText) }), ...(kind === undefined ? {} : { kind }) };
  return { store: args.switches.has('user') ? 'user' : 'project', place, edit, reason };
}

function rangeWords(flag: string, part: { readonly lowest?: string; readonly highest?: string } | undefined): readonly string[] {
  return part?.lowest === undefined && part?.highest === undefined ? [] : [`--${flag}`, `${part.lowest ?? ''}..${part.highest ?? ''}`];
}

function flagWords(flag: string, value: string | undefined): readonly string[] {
  return value === undefined ? [] : [`--${flag}`, value];
}

function endWords({ model, effort }: RuleEnds): readonly string[] {
  return [
    ...rangeWords('model', model),
    ...flagWords('model-usual', model?.usual),
    ...flagWords('pin', model?.pin),
    ...rangeWords('effort', effort),
    ...flagWords('effort-usual', effort?.usual),
  ];
}

/** The words of `policy set` the owner's key signs, in one fixed order: the area by session id, the reason last, --yes left out. */
export function policySetAct({ store, place, edit, reason }: PolicyChange): readonly string[] {
  const scope = store === 'user' ? ['--user'] : place.area === undefined ? ['--project'] : ['--area', place.area];
  return ['policy', 'set', ...scope, ...flagWords('kind', place.kind), ...(edit.kind === 'clear' ? ['--clear'] : endWords(edit.ends)), '--reason', reason];
}

/** The config file with `policy.rules` replaced, or without `policy` once no rule is left. */
function withRules(file: JsonRecord, rules: readonly PolicyRule[]): JsonRecord {
  const rest = Object.fromEntries(Object.entries(file).filter(([key]) => key !== 'policy'));
  return rules.length === 0 ? rest : { ...rest, policy: { rules } };
}

/** A change planned on one read of both stores. */
interface PlannedPolicy {
  /** The store's rules the change was planned on, compared again once the owner's key answered. */
  readonly stored: readonly PolicyRule[];
  readonly edited: EditedRules;
  /** The config file as read, for a change of the team's rules. */
  readonly file: JsonRecord;
}

function plannedEdit(rules: readonly PolicyRule[], change: PolicyChange): EditedRules {
  const answer = editRules(rules, change.place, change.edit);
  if (!answer.ok) throw new RefusedError(`nothing written: ${answer.problem}`);
  return answer.value;
}

/** Plans the change on the stores as they are now, or refuses it: a store no write may touch, or a band left empty. */
async function planChange(runtime: CliRuntime, kit: Kit, change: PolicyChange): Promise<PlannedPolicy> {
  const file = await configFileJson(runtime, kit.load.path);
  const config = change.store === 'project' ? checkedWholeConfig(file, runtime.userHome) : checkedNextConfig(file, runtime.userHome);
  const user = await readUserPolicy(runtime.files, kit.paths.kitHome);
  const [broken] = user.issues;
  if (change.store === 'user' && broken !== undefined) {
    throw new RefusedError(`nothing written: ${userPolicyPath(kit.paths.kitHome)}: ${formatIssue(broken)}; a write would drop it, so mend the file first`);
  }
  const models = modelsIfKnown(runtime);
  if (change.edit.kind === 'set' && models?.ladder !== undefined) {
    const problem = endsProblem(change.edit.ends, models.ladder);
    if (problem !== undefined) throw new RefusedError(`nothing written: ${problem}`);
  }
  const before: PolicyShowInput = { team: kit.paths.team, sessions: config.sessions, teamRules: config.policy.rules, userRules: user.rules, models };
  const stored = change.store === 'user' ? user.rules : config.policy.rules;
  const edited = plannedEdit(stored, change);
  refuseUnreadable(runtime, file, change, edited.rules);
  const refused = newlyRefusedBand(before, change.store === 'user' ? { ...before, userRules: edited.rules } : { ...before, teamRules: edited.rules });
  if (refused !== undefined) throw new RefusedError(`nothing written: the change leaves no band for ${refused}`);
  return { stored, edited, file };
}

/** Refuses rules the store's own reader would refuse or leave out, such as one over the most a store keeps. */
function refuseUnreadable(runtime: CliRuntime, file: JsonRecord, change: PolicyChange, rules: readonly PolicyRule[]): void {
  if (change.store === 'project') {
    checkedWholeConfig(withRules(file, rules), runtime.userHome);
    return;
  }
  const [issue] = userRulesIssues(rules);
  if (issue !== undefined) throw new RefusedError(`nothing written: ${formatIssue(issue)}`);
}

/** `the project's rule for lookup work: none -> effort ..medium`. */
function changeText(change: PolicyChange, { before, after }: EditedRules): string {
  const textOf = (rule: PolicyRule | undefined): string => (rule === undefined ? 'none' : ruleText(rule));
  return `${change.store === 'user' ? 'your own' : "the team's"} rule for ${placeText(change.place)}: ${textOf(before)} -> ${textOf(after)}`;
}

/** The write of one store and what it leaves to print after the change, run under that store's own lock. */
type StoreWrite = (planned: PlannedPolicy) => Promise<string>;

/** What every step of a write needs: the run, its team and the change. */
interface SetRun {
  readonly runtime: CliRuntime;
  readonly kit: Kit;
  readonly config: KitConfig;
  readonly change: PolicyChange;
}

function policyLocked<T>({ runtime, kit, config }: SetRun, task: () => Promise<T>): Promise<T> {
  return fileLockOf(runtime, join(kit.paths.kitHome, POLICY_LOCK_NAME), config.lock).run(task);
}

function writeLogLine({ runtime, kit, change }: SetRun, { before, after }: EditedRules, signed: boolean): Promise<void> {
  return appendPolicyLog(runtime.files, kit.paths.kitHome, {
    at: new Date(runtime.clock.now()).toISOString(),
    signed,
    scope: change.store,
    team: kit.paths.team,
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { after }),
    reason: change.reason,
  });
}

/**
 * Plans the change again under its store's lock, refuses one whose rules moved since `shown`, then writes it and its log
 * line. The team's rules are written under the config lock with the policy lock inside it, for the line; the person's
 * own under the policy lock alone.
 */
function writeChange(run: SetRun, shown: PlannedPolicy, signed: boolean): Promise<string> {
  const { runtime, kit, config, change } = run;
  const write = async (store: StoreWrite): Promise<string> => {
    const planned = await planChange(runtime, kit, change);
    if (!isDeepStrictEqual(planned.stored, shown.stored)) {
      throw new RefusedError('the rules changed while this change was confirmed; nothing written, run policy set again');
    }
    return `SET ${changeText(change, planned.edited)}${signed ? ", signed by the owner's key" : ''}${await store(planned)}`;
  };
  if (change.store === 'user') {
    return policyLocked(run, () =>
      write(async ({ edited }) => {
        const [issue] = await writeUserRules(runtime.files, kit.paths.kitHome, edited.rules);
        if (issue !== undefined) throw new RefusedError(`nothing written: ${formatIssue(issue)}`);
        await writeLogLine(run, edited, signed);
        return '';
      }),
    );
  }
  return configLockOf(runtime, kit, config).run((writer: ConfigWriter) =>
    policyLocked(run, () =>
      write(async ({ edited, file }) => {
        const backup = await writer.write(withRules(file, edited.rules), POLICY_SET_BACKUP_NAME);
        await writeLogLine(run, edited, signed);
        return `; the old config is at ${backup}`;
      }),
    ),
  );
}

/** `policy set --user|--project|--area <session> [--kind <kind>] [the ends | --clear] --reason "<why>" [--yes]`. */
export async function policySet(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'write');
  const change = await changeOf(args, async (text) => sessionIdOf(await rosterOf(runtime, kit, config), text));
  const proof = await teamProofState(runtime, kit.paths, config);
  if (!args.switches.has('yes')) {
    const { edited } = await planChange(runtime, kit, change);
    const add = proof.kind === 'off' ? 'add --yes to write, in your own terminal' : "add --yes in your own terminal: the owner's key signs it";
    runtime.out.stdout(`PREVIEW ${changeText(change, edited)}; nothing written (${add})`);
    return EXIT.ok;
  }
  const command = `${KIT_NAME} policy set`;
  refuseUnlessPerson(
    runtime,
    command,
    (mark) => `only the person changes a model and effort range, so ${command} --yes is refused where an agent runs it (${mark} is set: an agent's tool call, a script it runs or a hook); type it in your own terminal`,
  );
  const shown = await planChange(runtime, kit, change);
  const at = runtime.clock.now();
  const act = policySetAct(change);
  // Asked outside the locks, as the owner may take long; the rules are read again under them.
  const outcome = await proveOwnerAct(runtime, kit.paths, config, proof, { team: kit.paths.team, act, commit: null, cardDigest: null });
  if (outcome.kind === 'refused') {
    throw new RefusedError(`${proveRefusalText(outcome.refusal)}; the range is unchanged`);
  }
  const signed = outcome.kind === 'proved';
  runtime.out.stdout(await writeChange({ runtime, kit, config, change }, shown, signed));
  await recordOwnerAct(runtime, kit.paths, config, { at, act, outcome });
  if (!signed) runtime.out.stdout(POLICY_OFF_NOTE);
  return EXIT.ok;
}
