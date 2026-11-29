import { formatConfig } from '../config/load.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { sha256Of } from '../setup/backup.ts';
import type { ImportChecks } from './import-checks.ts';
import type { ImportPlan, PlannedTeam } from './import-plan.ts';

/**
 * The files a team import writes (T5476 design, section 2; T5950 slice I2): each team's planned files, with the
 * config of a team made root replaced by its detach's and the rules of the teams above appended to its rules.md, the
 * config of a team hung under a new parent naming that parent, and the import record each team keeps for undo. Pure:
 * the command writes them into a staging folder and moves each team's folder into place, only for a plan and checks
 * with no refusal.
 */

/** The team config's and rules' files in a team's folder, as the import plan and checks name them. */
const CONFIG_PATH = 'config.json';
const RULES_PATH = 'rules.md';

/** The import record's file in a team's folder; the install guard refuses a session's write to it. */
export const IMPORT_RECORD_PATH = 'state/imported.json';

/** The import record's format, raised when a field changes meaning, so an undo never misreads a newer record. */
export const IMPORT_RECORD_FORMAT = 1;

/** A file of one team, at its path in the team's folder (forward slashes), with the sha256 of its UTF-8 text. */
export interface ImportWrite {
  readonly path: string;
  readonly text: string;
  readonly sha256: string;
}

/** One team's writes: its files, then its import record, which lists every one of them. */
export interface TeamImportWrites {
  readonly team: string;
  readonly files: readonly ImportWrite[];
  readonly record: ImportWrite;
}

export interface ImportWriteInput {
  readonly plan: ImportPlan;
  readonly checks: ImportChecks;
  /** The sha256 of the bundle's manifest, as the owner typed it back to `--manifest-sha`. */
  readonly manifestSha256: string;
  /** When the import runs, as an ISO 8601 stamp. */
  readonly at: string;
}

function writeOf(path: string, text: string): ImportWrite {
  return { path, text, sha256: sha256Of(Buffer.from(text, 'utf8')) };
}

/** The config the import writes for a team: its detach's when made root, its new parent's name when re-parented. */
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
  const linked = record['team'];
  const link: JsonRecord = isRecord(linked) ? linked : {};
  return formatConfig({ ...record, team: { ...link, parent: team.parent } });
}

/** A team's files with its config and rules as the import writes them; a rules.md the bundle lacks is added. */
function filesOf(team: PlannedTeam, input: ImportWriteInput): ImportWrite[] {
  const config = configOf(team, input);
  const append = input.checks.detaches.find((planned) => planned.team === team.name)?.rulesAppend ?? '';
  // A record a bundle carries is an earlier import's, of files this import may not write the same: this one's replaces it.
  const own = input.plan.files.filter((file) => file.team === team.name && file.path !== IMPORT_RECORD_PATH);
  const files = own.map((file): ImportWrite => {
    if (file.path === CONFIG_PATH && config !== undefined) {
      return writeOf(file.path, config);
    }
    if (file.path === RULES_PATH && append !== '') {
      return writeOf(file.path, `${file.text}${append}`);
    }
    return { path: file.path, text: file.text, sha256: file.sha256 };
  });
  if (append !== '' && !own.some((file) => file.path === RULES_PATH)) {
    files.push(writeOf(RULES_PATH, append));
  }
  return files;
}

/** The import record's text: what an undo needs to remove exactly what the import wrote and nothing changed since. */
function recordOf(team: PlannedTeam, files: readonly ImportWrite[], input: ImportWriteInput): ImportWrite {
  const record: JsonRecord = {
    format: IMPORT_RECORD_FORMAT,
    team: team.name,
    at: input.at,
    manifestSha256: input.manifestSha256,
    files: files.map((file) => ({ path: file.path, sha256: file.sha256 })),
  };
  return writeOf(IMPORT_RECORD_PATH, `${JSON.stringify(record, null, 2)}\n`);
}

/** Each planned team's writes, in the plan's order. */
export function importWrites(input: ImportWriteInput): TeamImportWrites[] {
  return input.plan.teams.map((team) => {
    const files = filesOf(team, input);
    return { team: team.name, files, record: recordOf(team, files, input) };
  });
}
