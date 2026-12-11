import type { Files } from '../core/files.ts';
import { KIT_NAME } from '../core/home.ts';
import { launcherRecordPath, readLauncherRecord } from '../restore/launcher-refresh.ts';
import type { RegisteredPart } from '../restore/launcher-survey.ts';
import type { UnownedWarning } from './unowned.ts';

/** The first of the part's program and script that is gone; undefined when both are there. */
async function goneOf(files: Files, part: RegisteredPart): Promise<string | undefined> {
  for (const path of [part.program, part.script]) {
    if ((await files.stamp(path)) === undefined) {
      return path;
    }
  }
  return undefined;
}

/**
 * RESTORE-DEAD and RESTORE-STRAY (T2030), for `check`: from the launcher record (src/restore/launcher-refresh.ts), each
 * part teamrig set up to start the restore (the logon entry, a shortcut) whose program or script is gone, such as a pin
 * left on a Node or a launcher a cleanup removed, and each shortcut or logon entry of teamrig's name that starts
 * anything else. It reads only the record and looks each registered file up, and spawns nothing: the refresh at each
 * new version's first session start, `restore install` and `restore uninstall` read the machine and write the record.
 * RESTORE-MISSING (T6908): on a system with a logon entry teamrig can set (`logonWhere`, where it would live), a record
 * that lists no logon entry while nobody ran `restore uninstall`, so a restart of this machine brings no session back,
 * as on a machine a team was moved or imported to. A record of no survey (none, an older format or a newer one) flags
 * nothing. The restore is this machine's, every team's, not one session's area, so each is a warning no session owns
 * and goes to the lead.
 */
export async function restoreLauncherWarnings(files: Files, kitHome: string, logonWhere: string | undefined): Promise<UnownedWarning[]> {
  const record = await readLauncherRecord(files, kitHome);
  const survey = record?.survey;
  if (record === undefined || survey === undefined) {
    return [];
  }
  const source = `the restore launcher record ${launcherRecordPath(kitHome)}`;
  const hasLogon = [...survey.registered, ...survey.found].some((part) => part.kind === 'logon');
  const missing: UnownedWarning[] =
    logonWhere === undefined || record.uninstalled || hasLogon ? [] : [{ key: 'restore-missing', source, text: restoreMissingText(logonWhere) }];
  const dead: UnownedWarning[] = [];
  for (const part of survey.registered) {
    const gone = await goneOf(files, part);
    if (gone !== undefined) {
      const text = `RESTORE-DEAD ${part.where} starts ${gone}, which is gone: run ${KIT_NAME} restore install --yes, which writes the launchers and repoints it`;
      dead.push({ key: `restore-dead ${part.where}`, source, text });
    }
  }
  const stray = survey.found.map((part) => ({
    key: `restore-stray ${part.where}`,
    source,
    text:
      `RESTORE-STRAY ${part.where} runs ${part.runs}, not what ${KIT_NAME} restore install set up: run ${KIT_NAME} restore install --yes to repoint it, ` +
      `or remove it and run ${KIT_NAME} restore install --yes (uninstall --yes where nothing should restore at logon) to update the record`,
  }));
  return [...missing, ...dead, ...stray];
}

/** The RESTORE-MISSING line, which `doctor` shares: no logon entry at `where` starts the restore, and the two fixes. */
export function restoreMissingText(where: string): string {
  return (
    `RESTORE-MISSING no logon entry at ${where} starts the restore, so a restart of this machine brings no session back: ` +
    `run ${KIT_NAME} restore install --yes, or ${KIT_NAME} restore uninstall --yes where nothing should restore at logon`
  );
}
