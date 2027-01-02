import { DEFAULT_REGISTER } from '../config/defaults.ts';
import { formatConfig } from '../config/load.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { parseJsonl, toJsonlLine } from '../core/jsonl.ts';
import { remarkedSnapshot } from '../register/description-marks.ts';
import { eventRecord, TASK_LINE_VERSION, type ImportedEvent } from '../register/events.ts';
import { layoutPaths } from '../register/layout.ts';
import { TASK_ID } from '../register/model.ts';
import { sha256Of } from '../setup/backup.ts';
import { EVENTS_PATH, type ImportChecks } from './import-checks.ts';
import type { PlannedHostImport } from './import-host-plan.ts';
import { IMPORT_RECORD_PATH } from './import-places.ts';
import type { ImportPlan, PlannedTeam } from './import-plan.ts';
import { withoutBudgetKeys } from './parent-supply.ts';
import { withoutAbout } from './project-about.ts';

/**
 * The files a team import writes (T5476 design, section 2; T5950 slice I2): each team's planned files, with the
 * config of a team made root replaced by its detach's and the rules of the teams above appended to its rules.md, the
 * config of a team hung under a new parent naming that parent, without the week keys the owner dropped for it, the
 * register snapshot's description marks made again from the imported history (T7882), and the import record each team
 * keeps for undo. Pure:
 * the command writes them into a staging folder and moves each team's folder into place, only for a plan and checks
 * with no refusal.
 */

/** The team config's and rules' files in a team's folder, as the import plan and checks name them. */
const CONFIG_PATH = 'config.json';
const RULES_PATH = 'rules.md';
const REGISTER = layoutPaths(EVENTS_PATH);

/**
 * The import record's format, raised when a field changes meaning, so an undo never misreads a newer record. Format 2
 * (T6608) adds `hostFiles`, the AI CLIs' own files the import wrote outside the teams folder; a format 1 record has
 * none, and the undo still reads it. `tasks` (T6524), the task ids the import wrote, came later in format 2: an older
 * teamrig skips it, and a record without it only leaves the undo unable to name the tasks added since.
 */
export const IMPORT_RECORD_FORMAT = 2;

/** A file of one team, at its path in the team's folder (forward slashes), with its exact bytes and their sha256. */
export interface ImportWrite {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

/** One team's writes: its files, then its import record, which lists every one of them. */
export interface TeamImportWrites {
  readonly team: string;
  readonly files: readonly ImportWrite[];
  readonly record: ImportWrite;
}

/**
 * Who runs an import: a team's lead by its session id, or the person in their own run (T6716), whom each imported
 * event names by its team's owner marker (`register.ownerSource`), as the register names the owner everywhere.
 */
export type ImportedBy = { readonly kind: 'session'; readonly id: string } | { readonly kind: 'owner' };

export interface ImportWriteInput {
  readonly plan: ImportPlan;
  readonly checks: ImportChecks;
  /** The sha256 of the bundle's manifest, as the owner typed it back to `--manifest-sha`. */
  readonly manifestSha256: string;
  /** When the import runs, as an ISO 8601 stamp. */
  readonly at: string;
  /** Who runs the import, which writes each imported event. */
  readonly by: ImportedBy;
  /** The AI CLIs' own files the import writes once every team is in place: the first team's record lists them. */
  readonly hostFiles: readonly PlannedHostImport[];
}

function writeOf(path: string, text: string): ImportWrite {
  const bytes = Uint8Array.from(Buffer.from(text, 'utf8'));
  return { path, bytes, sha256: sha256Of(bytes) };
}

/**
 * The config the import writes for a team: its detach's when made root; when re-parented, its new parent's name and
 * none of the week keys the owner dropped by `--drop-keys`, so the parent's apply, nor its project's `about`, which
 * only a root team keeps.
 */
function configOf(team: PlannedTeam, input: ImportWriteInput): string | undefined {
  const detach = input.checks.detaches.find((planned) => planned.team === team.name);
  if (detach !== undefined) {
    return formatConfig(detach.config);
  }
  if (team.parent === team.bundleParent) {
    return undefined;
  }
  const record = input.checks.configs.find((config) => config.team === team.name)?.record;
  if (record === undefined) {
    return undefined;
  }
  const dropped = input.checks.supplies.find((supply) => supply.team === team.name)?.keys.filter((key) => key.dropped).map((key) => key.key) ?? [];
  const kept = withoutAbout(withoutBudgetKeys(record, dropped));
  const linked = kept['team'];
  const link: JsonRecord = isRecord(linked) ? linked : {};
  return formatConfig({ ...kept, team: { ...link, parent: team.parent } });
}

/**
 * The imported event lines for each task of the team that leaves an audit, owner card or approval behind: one per
 * task, as the fold reads a task's state from its own events alone; empty when none does.
 */
function importedLinesOf(team: PlannedTeam, input: ImportWriteInput): string {
  const ids = new Set(input.checks.uncarried.filter((mark) => mark.team === team.name).map((mark) => mark.task));
  const by = byOf(team, input);
  return [...ids]
    .map((id) => {
      const event: ImportedEvent = { v: TASK_LINE_VERSION, type: 'imported', id, at: input.at, by, manifestSha256: input.manifestSha256 };
      return toJsonlLine(eventRecord(event));
    })
    .join('');
}

/** The name a team's imported events give who ran the import: the session, or the team's own owner marker. */
function byOf(team: PlannedTeam, input: ImportWriteInput): string {
  if (input.by.kind === 'session') {
    return input.by.id;
  }
  // A team whose config the checks could not read refuses the import before any write, so the default is never reached there.
  return input.checks.configs.find((config) => config.team === team.name)?.config.register.ownerSource ?? DEFAULT_REGISTER.ownerSource;
}

/** The bundled events text with the imported lines appended, on a line of their own. */
function withImported(text: string, lines: string): string {
  return text === '' || text.endsWith('\n') ? `${text}${lines}` : `${text}\n${lines}`;
}

/** A team's files with its config and rules as the import writes them; a rules.md the bundle lacks is added. */
function filesOf(team: PlannedTeam, input: ImportWriteInput): ImportWrite[] {
  const config = configOf(team, input);
  const imported = importedLinesOf(team, input);
  const append = input.checks.detaches.find((planned) => planned.team === team.name)?.rulesAppend ?? '';
  // A record a bundle carries is an earlier import's, of files this import may not write the same: this one's replaces it.
  const own = input.plan.files.filter((file) => file.team === team.name && file.path !== IMPORT_RECORD_PATH);
  const files = own.map((file): ImportWrite => {
    if (file.path === CONFIG_PATH && config !== undefined) {
      return writeOf(file.path, config);
    }
    // A binary rules.md or events file never gets here: the import checks refuse it, as teamrig reads both as text.
    if (file.path === RULES_PATH && append !== '' && file.text !== undefined) {
      return writeOf(file.path, `${file.text}${append}`);
    }
    if (file.path === EVENTS_PATH && imported !== '' && file.text !== undefined) {
      return writeOf(file.path, withImported(file.text, imported));
    }
    if (file.path === REGISTER.snapshot && file.text !== undefined) {
      const remarked = remarkedSnapshot(file.text, (n) => own.find((segment) => segment.path === REGISTER.segment(n))?.text);
      if (remarked !== file.text) {
        return writeOf(file.path, remarked);
      }
    }
    return { path: file.path, bytes: file.bytes, sha256: file.sha256 };
  });
  if (append !== '' && !own.some((file) => file.path === RULES_PATH)) {
    files.push(writeOf(RULES_PATH, append));
  }
  if (imported !== '' && !own.some((file) => file.path === EVENTS_PATH)) {
    files.push(writeOf(EVENTS_PATH, imported));
  }
  return files;
}

/**
 * A host file as the record lists it: what the undo gives the host's move files port again to find its folder (the
 * project's folder on this machine among them), and the sha256 of what the import wrote at its path below it.
 */
function recordedHostFile(file: PlannedHostImport): JsonRecord {
  return {
    host: file.host,
    kind: file.kind,
    ...(file.project === undefined ? {} : { project: file.project }),
    ...(file.projectFolder === undefined ? {} : { projectFolder: file.projectFolder }),
    path: file.path,
    sha256: file.sha256,
  };
}

/**
 * Each task id an events file's lines name, once, in the order they first appear: a line in a newer or damaged shape
 * counts too, so the undo never shows a task the import wrote as one added since (T6524).
 */
export function taskIdsIn(text: string): string[] {
  const ids = new Set<string>();
  for (const line of parseJsonl(text).records) {
    const id = line.record['id'];
    if (typeof id === 'string' && TASK_ID.test(id)) {
      ids.add(id);
    }
  }
  return [...ids];
}

/** The import record's text: what an undo needs to remove exactly what the import wrote and nothing changed since. */
function recordOf(team: PlannedTeam, files: readonly ImportWrite[], hostFiles: readonly PlannedHostImport[], input: ImportWriteInput): ImportWrite {
  const events = files.find((file) => file.path === EVENTS_PATH);
  const record: JsonRecord = {
    format: IMPORT_RECORD_FORMAT,
    team: team.name,
    at: input.at,
    manifestSha256: input.manifestSha256,
    files: files.map((file) => ({ path: file.path, sha256: file.sha256 })),
    hostFiles: hostFiles.map(recordedHostFile),
    // The tasks the import wrote, so the undo can name each one the team added since (T6524); none when it wrote no events.
    tasks: events === undefined ? [] : taskIdsIn(Buffer.from(events.bytes).toString('utf8')),
  };
  return writeOf(IMPORT_RECORD_PATH, `${JSON.stringify(record, null, 2)}\n`);
}

/**
 * Each planned team's writes, in the plan's order. The AI CLIs' files go in the first team's record alone, so one
 * undo takes them back; a plan with host files and no team has no record to hold them, and throws.
 */
export function importWrites(input: ImportWriteInput): TeamImportWrites[] {
  if (input.plan.teams.length === 0 && input.hostFiles.length > 0) {
    throw new Error('an import with AI CLI files and no team has no import record to list them in');
  }
  return input.plan.teams.map((team, index) => {
    const files = filesOf(team, input);
    return { team: team.name, files, record: recordOf(team, files, index === 0 ? input.hostFiles : [], input) };
  });
}
