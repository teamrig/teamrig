import { extname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { releaseName } from '../../config/migrate.ts';
import { settingAt, settingValueOf, withSetting } from '../../config/setting-edit.ts';
import { entryRows, isOwnerOnly, isOwnerSettable, rowsUnder, settingRows, type SettingRow } from '../../config/settings.ts';
import type { KitConfig } from '../../config/types.ts';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import { KIT_NAME } from '../../core/home.ts';
import { ID_PATTERN } from '../../core/ids.ts';
import { clientRootOf } from '../../exec/client-integrity.ts';
import { ownerProofAdapterOf } from '../../owner-proof/port.ts';
import type { ProofState } from '../../owner-proof/state.ts';
import { refuseUnlessPerson } from '../agent-run.ts';
import { noPositionals, UsageError, type ParsedArgs } from '../args.ts';
import { writeConfigMigration } from '../config-migration.ts';
import { callerOf } from '../inputs.ts';
import {
  checkedNextConfig,
  configFileJson,
  configLockOf,
  foundTeamOf,
  issueText,
  leadOnly,
  lookForTeam,
  openKit,
  openTeamKit,
  requireConfig,
  rewritableConfig,
  rosterOf,
  type Kit,
  type LoadedConfig,
} from '../kit.ts';
import { teamUnsignedTargets } from '../owner-gate-check.ts';
import { proveOwnerAct, proveRefusalText, recordOwnerAct, teamProofState } from '../owner-proof-act.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { loadTree } from '../tree.ts';
import { enrolCommand } from './owner-enrol.ts';

/**
 * The config schema beside this CLI: the plugin's own copy for the installed CLI (`<plugin>/dist/cli/main.js`), the
 * repository's for one run from source (`<repo>/src/cli/main.ts`).
 */
export function configSchemaPathOf(script: string): string {
  const root = clientRootOf(script);
  return extname(script) === '.ts' ? join(root, 'plugins', 'teamrig', 'config.schema.json') : join(root, 'config.schema.json');
}

/**
 * `config get [<key>] [--json] [--team <id>]`: every key of the team config the schema describes, or those at and
 * under `<key>`, with its value, its default and whether `config set` may change it; `--json` for a settings screen,
 * `--team` for another team of the caller's tree (#1513), so the pane reads every team through teamrig.
 */
export async function get(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const [key, extra] = args.positionals;
  if (extra !== undefined) {
    throw new UsageError(`unexpected "${extra}"`);
  }
  const { load } = await readKitOf(runtime, args.flags.get('team'));
  if (load.status === 'missing') {
    throw new RefusedError(`no team config at ${load.path}`);
  }
  if (load.status === 'unreadable') {
    throw new RefusedError(`${load.path} cannot be read: ${issueText(load.issue)}; teamrig config validate shows it`);
  }
  const all = await settingRowsOf(runtime, load, key);
  const rows = key === undefined ? all : rowsUnder(all, key);
  if (rows.length === 0) {
    throw new RefusedError(`the config has no key ${key ?? ''}; teamrig config get lists them`);
  }
  if (args.switches.has('json')) {
    runtime.out.stdout(JSON.stringify({ file: load.path, rows }));
    return EXIT.ok;
  }
  rows.forEach((row) => runtime.out.stdout(settingLine(row)));
  return EXIT.ok;
}

/** The config schema beside this CLI, and every key it describes read against the team's file. */
export interface SchemaSettings {
  readonly schema: JsonRecord;
  readonly rows: readonly SettingRow[];
}

/**
 * The kit `config get` and `config validate` read: the caller's team's, else with `--team` that of another team of the
 * caller's tree, above, below or beside it; a team outside the tree, or with no config here, is refused. Run where no
 * team is found there is no tree to keep to, so `--team` names any team with a config here, for the person alone: a
 * missing team proves no person, as an agent's run can clear `$TEAMRIG_TEAM`. Who asks is told before whether the team
 * is there, so the refusal says nothing of it.
 */
async function readKitOf(runtime: CliRuntime, team: string | undefined): Promise<Kit> {
  if (team === undefined) {
    return openTeamKit(runtime);
  }
  const found = await lookForTeam(runtime);
  if (found.kind === 'none') {
    refuseUnlessPerson(
      runtime,
      'reading a team by --team where no team is found',
      (mark) =>
        `no team is found here, so --team would read any team of this kit home, which is refused where an agent runs it (${mark} is set: an agent's tool call, a script it runs or a hook); ` +
        "run it in a team's session for a team of its tree, or the person types it in their own terminal",
    );
    const kit = ID_PATTERN.test(team) ? await openKit(runtime, team) : undefined;
    if (kit === undefined || kit.load.status === 'missing') {
      throw new RefusedError(`no team ${team} with a config in this kit home`);
    }
    return kit;
  }
  const own = foundTeamOf(found).team;
  if (team === own) {
    return openKit(runtime, own);
  }
  const { tree } = await loadTree(runtime);
  if (tree.leadOf(team) === undefined) {
    throw new RefusedError(`no team ${team} with a config in this kit home`);
  }
  if (!tree.sameTree(own, team)) {
    throw new RefusedError(`team ${team} is not in team ${own}'s tree: --team names a team above, below or beside yours`);
  }
  return openKit(runtime, team);
}

/**
 * The schema and its rows for a loaded config; undefined when the schema file is missing or holds no JSON object.
 * It names no path and refuses nothing, so a caller that must never serve a place on the disk (`teamrig read`) tells
 * the lack in its own words.
 */
export async function schemaSettingsOf(runtime: CliRuntime, load: LoadedConfig): Promise<SchemaSettings | undefined> {
  const schema = parsedRecord(await runtime.files.read(configSchemaPathOf(runtime.self.script)));
  if (schema === undefined) {
    return undefined;
  }
  // The file as written, so a row shows what the team set, not the parsed value; an older format is read migrated, as
  // every command reads it.
  const raw = load.pending?.migrated ?? parsedRecord(await runtime.files.read(load.path)) ?? {};
  return { schema, rows: settingRows(schema, raw, load.issues) };
}

/** The rows of {@link schemaSettingsOf} for `team`'s config; undefined when it did not load or the schema could not be read. */
export async function teamSettingRows(runtime: CliRuntime, team: string): Promise<readonly SettingRow[] | undefined> {
  const kit = await openKit(runtime, team);
  return kit.load.status === 'loaded' ? (await schemaSettingsOf(runtime, kit.load))?.rows : undefined;
}

/**
 * The rows of {@link schemaSettingsOf} for `config get` and `config set`, which refuse without a schema; with `key` under
 * an entry of a map the file holds (`delivery.repos.<name>.shipTool`), that entry's rows, which the full list shows only
 * as the map.
 */
async function settingRowsOf(runtime: CliRuntime, load: LoadedConfig, key?: string): Promise<readonly SettingRow[]> {
  const settings = await schemaSettingsOf(runtime, load);
  if (settings === undefined) {
    throw new RefusedError(`no config schema at ${configSchemaPathOf(runtime.self.script)}; reinstall teamrig`);
  }
  if (key === undefined || rowsUnder(settings.rows, key).length > 0) {
    return settings.rows;
  }
  const raw = load.pending?.migrated ?? parsedRecord(await runtime.files.read(load.path)) ?? {};
  return entryRows(settings.schema, raw, load.issues, key);
}

export const SET_BACKUP_NAME = 'config.set';

/**
 * `config set <key> <value> | <key> --unset [--yes]`, the lead only: one key `config get` marks editable, its value
 * read by the key's type; --unset removes it so it reads its default. Without --yes it shows the change. The loader
 * checks the whole new config before it is written, so a config with a problem elsewhere is refused until fixed, and a
 * set that fixes the only problem goes through; the old file is kept in the backups folder. An owner-gated key of one
 * value stays read-only until the owner enrolled a key; then the owner, not the lead, sets it with that key's proof. A key
 * only the owner changes is refused with the step they take (ownerStep), and a project's `about` on a team under
 * another is refused naming the root that keeps it (refuseAboutUnderRoot).
 */
export async function set(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const [key, text, extra] = args.positionals;
  const unset = args.switches.has('unset');
  if (key === undefined) {
    throw new UsageError('config set needs <key> <value>, or <key> --unset');
  }
  if (unset && text !== undefined) {
    throw new UsageError(`--unset takes no value, not "${text}"`);
  }
  if (!unset && text === undefined) {
    throw new UsageError(`config set ${key} needs a value, or --unset to read its default`);
  }
  if (extra !== undefined) {
    throw new UsageError(`unexpected "${extra}"; quote a value with spaces`);
  }
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const load = rewritableConfig(kit);
  const rows = await settingRowsOf(runtime, load);
  const row = keyRowOf(rows, key);
  const proof = isOwnerSettable(row) ? await teamProofState(runtime, kit.paths, config) : undefined;
  if (row.readOnly !== undefined && (proof === undefined || proof.kind === 'off')) {
    const step = isOwnerOnly(row) ? `; ${await ownerStep(runtime, load.path, row, text)}` : '';
    throw new RefusedError(`${key} is read-only: ${row.readOnly}${step}`);
  }
  const typed = text === undefined ? undefined : settingValueOf(row, text);
  if (typed !== undefined && !typed.ok) {
    throw new RefusedError(typed.problem);
  }
  const value = typed?.value;
  if (proof !== undefined) {
    // The owner's proof stands in for the lead's say: the owner, not a session, sets an owner gate.
    return ownerSet(runtime, { kit, config, path: load.path, rows, row, key, value, text, act: configSetAct(key, text), proof, yes: args.switches.has('yes') });
  }
  leadOnly(await rosterOf(runtime, kit, config), callerOf(args.flags, runtime.env), 'changes the team config');
  if (!unset) {
    await refuseAboutUnderRoot(runtime, kit.paths.team, config.team?.parent, key);
  }
  return configLockOf(runtime, kit, config).run(async (writer) => {
    // Read under the lock, so a change written meanwhile is kept.
    const file = await configFileJson(runtime, load.path);
    const old = settingAt(file, key);
    if (isDeepStrictEqual(old, value)) {
      runtime.out.stdout(`UNCHANGED ${key} ${shownSetting(old, row)}`);
      return EXIT.ok;
    }
    const next = withSetting(file, key, value);
    checkedNextConfig(next, runtime.userHome);
    const what = `${key} ${shownSetting(old, row)} -> ${shownSetting(value, row)}`;
    if (!args.switches.has('yes')) {
      runtime.out.stdout(`PREVIEW set ${what}; nothing written (add --yes to write)`);
      return EXIT.ok;
    }
    const backup = await writer.write(next, SET_BACKUP_NAME);
    runtime.out.stdout(`SET ${what}; the old config is at ${backup}`);
    return EXIT.ok;
  });
}

/**
 * Refuses a set of `about` on a team with a parent, naming the root team that keeps it: the parser knows only the
 * parent, which may itself be under another. The parent is named where no root can be told, its chain being a loop or
 * ending at a team with no config. `--unset` stays open, as it clears a block written by hand.
 */
async function refuseAboutUnderRoot(runtime: CliRuntime, team: string, parent: string | undefined, key: string): Promise<void> {
  if (parent === undefined || !key.startsWith('about.')) {
    return;
  }
  const { tree } = await loadTree(runtime);
  const top = tree.node(tree.rootOf(team) ?? '');
  const home = top !== undefined && top.parent === undefined ? `its root team ${top.team}` : `the root above its parent ${parent}`;
  throw new RefusedError(`${key} is set only on a root team, and ${team} is not one: the lead of ${home} sets it there`);
}

/** A value a shell passes on as typed, on every system; any other is left for the owner to type. */
const PLAIN_VALUE = /^[A-Za-z0-9._/-]+$/;

/**
 * The `config set` line the owner types, with the value where it needs no quoting. It has no `--yes`: the value may be
 * one an agent's refused run chose, so the owner first sees the change, whose preview says how to write it.
 */
function ownerSetLine(key: string, text: string | undefined): string {
  const value = text === undefined ? '--unset' : PLAIN_VALUE.test(text) ? text : '<value>';
  return `${KIT_NAME} config set ${key} ${value}`;
}

/**
 * What the owner does to change a key only they change while no owner key is enrolled: by hand in the config file, and
 * for a key `config set` can write, the enrol that lets them type it. The enrol is named only where the system's
 * adapter can make a key now, or once the person did the fix it names; elsewhere that line would always be refused.
 */
async function ownerStep(runtime: CliRuntime, path: string, row: SettingRow, text: string | undefined): Promise<string> {
  const edit = text === undefined ? `remove ${row.path} from ${path}` : `set ${row.path} in ${path}`;
  const byHand = `only the owner changes it: in your own editor, ${edit}, then run ${KIT_NAME} config validate`;
  const adapterId = isOwnerSettable(row) ? ownerProofAdapterOf(runtime.platform) : undefined;
  if (adapterId === undefined) {
    return byHand;
  }
  const readiness = await runtime.ownerProof(adapterId).readiness();
  if (readiness.kind === 'unavailable' && readiness.fix === undefined) {
    return byHand;
  }
  const first = readiness.kind === 'unavailable' ? `${readiness.fix}, then ` : '';
  return `${byHand}; or ${first}enrol an owner key once (${enrolCommand(adapterId)}), then run ${ownerSetLine(row.path, text)}, both in your own terminal`;
}

/** The words of `config set` the owner's key signs: the key and its value as typed, or `--unset`. */
export function configSetAct(key: string, text: string | undefined): readonly string[] {
  return ['config', 'set', key, text ?? '--unset'];
}

interface OwnerSet {
  readonly kit: Kit;
  readonly config: KitConfig;
  readonly path: string;
  /** The rows read with `row`, so the owner gate check reads the file as this set does. */
  readonly rows: readonly SettingRow[];
  readonly row: SettingRow;
  readonly key: string;
  readonly value: unknown;
  /** The value as typed; undefined for --unset. */
  readonly text: string | undefined;
  readonly act: readonly string[];
  readonly proof: ProofState;
  readonly yes: boolean;
}

/**
 * `config set` of an owner-gated key once the owner enrolled a key (T5900 S4): without --yes a preview, in any run;
 * with --yes only in the person's own run, after their key signed the act. The gesture runs outside the config lock,
 * as the owner may take long; the file is read again under it, and a value changed meanwhile refuses the write, since
 * the owner signed against the value they were shown. A value the key already holds is signed as it stands when no
 * act the owner's key signed accounts for it (T7521), such as one set before the key was enrolled: the owner's way to
 * clear its OWNER-GATE-UNPROVEN; else it is unchanged and asks no gesture.
 */
async function ownerSet(runtime: CliRuntime, set: OwnerSet): Promise<ExitCode> {
  const { kit, config, row, key, value } = set;
  if (set.yes) {
    refuseUnlessPerson(
      runtime,
      `${KIT_NAME} config set ${key}`,
      (mark) =>
        `${key} is an owner gate, so ${KIT_NAME} config set of it is refused where an agent runs it (${mark} is set: an agent's tool call, a script it runs or a hook); ` +
        `the owner types it in their own terminal: ${ownerSetLine(key, set.text)}`,
    );
  }
  const shown = await configFileJson(runtime, set.path);
  const old = settingAt(shown, key);
  if (isDeepStrictEqual(old, value)) {
    return (await unproven(runtime, set)) ? signAsItStands(runtime, set, old) : unchanged(runtime, key, old, row);
  }
  checkedNextConfig(withSetting(shown, key, value), runtime.userHome);
  const what = `${key} ${shownSetting(old, row)} -> ${shownSetting(value, row)}`;
  if (!set.yes) {
    runtime.out.stdout(`PREVIEW set ${what}; nothing written (add --yes: the owner's key signs it)`);
    return EXIT.ok;
  }
  const at = runtime.clock.now();
  const outcome = await proveOwnerAct(runtime, kit.paths, config, set.proof, { team: kit.paths.team, act: set.act, commit: null, cardDigest: null });
  if (outcome.kind === 'refused') {
    throw new RefusedError(`${proveRefusalText(outcome.refusal)}; ${key} is unchanged`);
  }
  return configLockOf(runtime, kit, config).run(async (writer) => {
    const file = await configFileJson(runtime, set.path);
    if (!isDeepStrictEqual(settingAt(file, key), old)) {
      throw new RefusedError(`${key} changed while the owner's key was asked (now ${shownSetting(settingAt(file, key), row)}); nothing written, run config set again`);
    }
    const next = withSetting(file, key, value);
    checkedNextConfig(next, runtime.userHome);
    const backup = await writer.write(next, SET_BACKUP_NAME);
    await recordOwnerAct(runtime, kit.paths, config, { at, act: set.act, outcome });
    runtime.out.stdout(`SET ${what}, signed by the owner's key; the old config is at ${backup}`);
    return EXIT.ok;
  });
}

function unchanged(runtime: CliRuntime, key: string, value: unknown, row: SettingRow): ExitCode {
  runtime.out.stdout(`UNCHANGED ${key} ${shownSetting(value, row)}`);
  return EXIT.ok;
}

/** Whether the owner gate check finds no act the owner's key signed that left `set.key` as it is (T7521). */
async function unproven(runtime: CliRuntime, set: OwnerSet): Promise<boolean> {
  const unsigned = await teamUnsignedTargets(runtime, { paths: set.kit.paths, config: set.config }, async () => set.rows);
  return unsigned.has(set.key);
}

/**
 * Signs the value `set.key` holds as it stands and keeps the act, writing nothing to the config: the act accounts for
 * the value from now on. The value is read again under the lock after the gesture, as for a change.
 */
async function signAsItStands(runtime: CliRuntime, set: OwnerSet, old: unknown): Promise<ExitCode> {
  const { kit, config, row, key } = set;
  const what = `${key} ${shownSetting(old, row)} as it stands, which no act the owner's key signed set`;
  if (!set.yes) {
    runtime.out.stdout(`PREVIEW sign ${what}; nothing written (add --yes: the owner's key signs it)`);
    return EXIT.ok;
  }
  const at = runtime.clock.now();
  const outcome = await proveOwnerAct(runtime, kit.paths, config, set.proof, { team: kit.paths.team, act: set.act, commit: null, cardDigest: null });
  if (outcome.kind === 'refused') {
    throw new RefusedError(`${proveRefusalText(outcome.refusal)}; ${key} stays unsigned`);
  }
  return configLockOf(runtime, kit, config).run(async () => {
    const now = settingAt(await configFileJson(runtime, set.path), key);
    if (!isDeepStrictEqual(now, old)) {
      throw new RefusedError(`${key} changed while the owner's key was asked (now ${shownSetting(now, row)}); nothing kept, run config set again`);
    }
    await recordOwnerAct(runtime, kit.paths, config, { at, act: set.act, outcome });
    runtime.out.stdout(`SIGNED ${key} ${shownSetting(old, row)} as it stands, by the owner's key; the config is unchanged`);
    return EXIT.ok;
  });
}

/** The row of `key`; refused for an unknown key or a group. Whether it is read-only is the caller's to judge. */
function keyRowOf(rows: readonly SettingRow[], key: string): SettingRow {
  const row = rows.find((candidate) => candidate.path === key);
  if (row === undefined) {
    const under = rowsUnder(rows, key);
    throw new RefusedError(
      under.length === 0 ? `the config has no key ${key}; teamrig config get lists them` : `${key} holds ${under.length} keys; set one: ${under.map((one) => one.path).join(', ')}`,
    );
  }
  return row;
}

function shownSetting(value: unknown, row: SettingRow): string {
  if (value !== undefined) {
    return JSON.stringify(value);
  }
  return row.default === undefined ? '(unset)' : `(unset: default ${JSON.stringify(row.default)})`;
}

function settingLine(row: SettingRow): string {
  const value = row.value === undefined ? '(unset)' : JSON.stringify(row.value);
  const notes = [
    ...(row.isDefault || row.default === undefined ? [] : [`default ${JSON.stringify(row.default)}`]),
    ...(row.readOnly === undefined ? [] : [`read-only: ${row.readOnly}`]),
    ...(row.problem === undefined ? [] : [`problem: ${row.problem}, read as its default`]),
  ];
  return notes.length === 0 ? `${row.path} ${value}` : `${row.path} ${value}  (${notes.join('; ')})`;
}

function parsedRecord(text: string | undefined): JsonRecord | undefined {
  if (text === undefined) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** `config validate [--team <id>]`: every problem in the team config; exit 1 when there is any. `--team` as for `get`. */
export async function validate(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { load } = await readKitOf(runtime, args.flags.get('team'));
  switch (load.status) {
    case 'missing':
      throw new RefusedError(`no team config at ${load.path}`);
    case 'unreadable':
      runtime.out.stdout(`INVALID ${load.path}`);
      runtime.out.stdout(`  ${issueText(load.issue)}`);
      return EXIT.failed;
    case 'loaded':
      break;
  }
  if (load.newerVersion !== undefined) {
    runtime.out.stdout(`NOTE config version ${load.newerVersion} is from a newer teamrig: only the fields this one knows are checked`);
  }
  if (load.pending !== undefined) {
    runtime.out.stdout(`NOTE config version ${load.pending.fromVersion} is older than ${load.pending.toVersion}, read as ${load.pending.toVersion} in memory; teamrig config migrate shows the rewrite`);
  }
  if (load.issues.length > 0) {
    runtime.out.stdout(`INVALID ${load.path}: ${load.issues.length} problem(s), each read as its default until fixed`);
    load.issues.forEach((issue) => runtime.out.stdout(`  ${issueText(issue)}`));
    return EXIT.failed;
  }
  runtime.out.stdout(load.warnings.length === 0 ? `VALID ${load.path}` : `VALID ${load.path}, with ${load.warnings.length} warning(s)`);
  load.warnings.forEach((warning) => runtime.out.stdout(`  ${issueText(warning)}`));
  return EXIT.ok;
}

/**
 * `config migrate`: shows an older config rewritten in the current format; `--yes` writes it, keeping a backup of the
 * old file. Every command already reads the old file migrated in memory, and once the new version is written a tab on
 * a teamrig before its first release refuses every write until it restarts, so the preview names that release.
 */
export async function migrate(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const kit = await openTeamKit(runtime);
  const { load } = kit;
  if (load.status === 'loaded' && load.newerVersion !== undefined) {
    throw new RefusedError(`${load.path} is config version ${load.newerVersion}, from a newer teamrig; update teamrig instead`);
  }
  const config = requireConfig(kit, runtime, 'read');
  if (load.status !== 'loaded' || load.pending === undefined) {
    runtime.out.stdout(`UNCHANGED ${load.path} needs no migration`);
    return EXIT.ok;
  }
  const { pending } = load;
  if (!args.switches.has('yes')) {
    runtime.out.stdout(`PREVIEW ${load.path} from version ${pending.fromVersion} to ${pending.toVersion}; nothing written`);
    pending.changes.forEach((change) => runtime.out.stdout(`  ${change}`));
    runtime.out.stdout(
      `NOTE every command reads it as version ${pending.toVersion} already; once written, a tab on a teamrig before ${releaseName(pending.firstRelease)} refuses every write until it restarts. Restart those tabs, then: teamrig config migrate --yes`,
    );
    return EXIT.ok;
  }
  const written = await writeConfigMigration(runtime, kit, config);
  if (written.status === 'unchanged') {
    runtime.out.stdout(`UNCHANGED ${load.path} needs no migration`);
    return EXIT.ok;
  }
  runtime.out.stdout(`MIGRATED ${load.path} from version ${written.pending.fromVersion} to ${written.pending.toVersion}; the old file is at ${written.backup}`);
  written.pending.changes.forEach((change) => runtime.out.stdout(`  ${change}`));
  return EXIT.ok;
}
