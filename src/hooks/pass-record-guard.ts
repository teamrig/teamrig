import type { FileRoutes, HookEvent, HookReply, ShellCall } from '../ports/host/index.ts';
import { PASS_RECORD_FOLDER } from '../push-guard/pass-record.ts';
import { refusal } from './permission.ts';
import { readRouteOf, searchRouteOf } from './read-route.ts';
import { recordWordsOfLine } from './record-prose.ts';
import { isLoneTeamrigView } from './teamrig-view-line.ts';

/**
 * The pass-record guard: a tree's pass record (src/push-guard/pass-record.ts) lets a push or a merge skip the checks
 * that tree already passed, so only the repo's local runner may write one. The guard refuses a session's own write of
 * one: a file-writing call naming a path in the records' folder, and a shell line naming the folder at all (the line's
 * reads too, since a shell line's writes cannot be told from its reads; the tools that only read or search stay open,
 * and so does the prose of a line of only teamrig record commands).
 * It reads only the call: a script the line starts, or a path built when it runs, still reaches the folder, since
 * sessions and the runner share one account (stopgap T791: phase 2 runs the runner on an account of its own).
 */

/** A path with the records' folder as one of its folders, either slash, any case. */
const IN_RECORD_FOLDER = new RegExp(`(^|[\\\\/])${PASS_RECORD_FOLDER}[\\\\/]`, 'i');

/** True when the path has the records' folder as one of its folders: a record, or anything else in that folder. */
export function inPassRecordFolder(path: string): boolean {
  return IN_RECORD_FOLDER.test(path);
}

/** The folder's name as a word of its own: `.git/local-ci/x.json`, `'local-ci'`, not `my-local-ci`. */
const NAMES_RECORD_FOLDER = new RegExp(`(?<![\\w-])${PASS_RECORD_FOLDER}(?![\\w-])`, 'i');

/**
 * The texts of a shell line the guard judges: the line as written, or, when every text its shell may run is only
 * teamrig record commands (`recordWordsOfLine`), their words without the prose, so a note naming the folder is text
 * the register stores (T6785: a `teamrig add --description` naming it was refused).
 */
function judgedTexts(call: ShellCall, cwd: string | undefined, home: string): readonly string[] {
  const line = call.command;
  if (line === undefined) {
    return [];
  }
  const readings = call.readings.length === 0 ? [line] : call.readings;
  const record = recordWordsOfLine(readings, { cwd, home, dialect: call.dialect });
  return record === undefined ? [line] : record.map((word) => word.text);
}

/** What a call reaches of the pass records: the path it writes or the folder its line names, and the reason's words. */
interface PassRecordHit {
  readonly reached: string;
  readonly reach: string;
}

/** What in the call reaches the pass records; undefined when nothing does. */
function passRecordHitOf(event: HookEvent, home: string): PassRecordHit | undefined {
  const { call } = event;
  if (call?.kind === 'edit') {
    const path = call.files.map((file) => file.path).find((each) => each !== undefined && IN_RECORD_FOLDER.test(each));
    return path === undefined ? undefined : { reached: path, reach: `this ${call.name} writes ${path}, in the folder of the trees' pass records` };
  }
  // `teamrig view` only reads, only in the guarded places, so a line that runs it alone is no write (T7703).
  if (call?.kind === 'shell' && !isLoneTeamrigView(call)) {
    const named = judgedTexts(call, event.cwd, home).some((text) => NAMES_RECORD_FOLDER.test(text));
    return named ? { reached: PASS_RECORD_FOLDER, reach: `this ${call.name} line names ${PASS_RECORD_FOLDER}, the folder of the trees' pass records` } : undefined;
  }
  return undefined;
}

/** What in the call reaches the pass records, for the reason; undefined when nothing does. */
export function passRecordReach(event: HookEvent, home: string): string | undefined {
  return passRecordHitOf(event, home)?.reach;
}

/**
 * Why the call is refused, with what to do instead: the read and search routes of the host the call came from
 * (`routes`, undefined on a host that reads files through its shell).
 */
export function passRecordReason(reach: string, routes: FileRoutes | undefined): string {
  return (
    `teamrig pass-record guard: ${reach}. Only the repo's local runner writes a record, after every check passed on ` +
    'the tree (its pre-push hook, `ship.ts check`); one a session writes, moves or deletes would let a push or a merge ' +
    `skip the tree's tests. Run the repo's local checks instead; read a record with ${readRouteOf(routes)} and search ` +
    `code with ${searchRouteOf(routes)}. Do not retry this or route around it: a record that looks wrong goes to the lead.`
  );
}

/**
 * The reply to a file write or a shell call about to run: a refusal when it reaches the pass records, else none.
 * `home` is the user's home, where a `~` in the line's program words points; `routes` the host's file tools.
 */
export function passRecordGuardReply(event: HookEvent, home: string, routes: FileRoutes | undefined): HookReply | undefined {
  const hit = passRecordHitOf(event, home);
  return hit === undefined ? undefined : refusal(passRecordReason(hit.reach, routes), [hit.reached]);
}
