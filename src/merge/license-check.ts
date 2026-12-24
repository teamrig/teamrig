import type { LicensesConfig } from '../config/types.ts';
import { lockedLicensesOf } from '../package-guard/held-licenses.ts';
import { declaredLicenseOf, LICENSE_ADVICE, NONE_HELD, packageLicenseProblem, type LicenseProblem } from '../package-guard/licenses.ts';
import { lockedPackagesOf } from '../package-guard/npm-lock.ts';
import type { MergeGit } from './git.ts';
import { LOCKFILE } from './manifest.ts';

/**
 * Judges the licenses a branch's package-lock.json brings in, from the lockfile's own text: npm records each
 * package's license there, so nothing is asked of a registry. A package the base's lockfile already holds under the
 * same license is not judged again.
 */

/** How many packages a refusal lists before it counts the rest. */
const LISTED = 10;

/** What a package's name and version may hold to be shown: a lockfile is a branch's own text, so anything else is not repeated. */
const SHOWABLE = /^[\w@/.~+-]{1,250}$/u;

/** What the check says of a change: why it may not merge, or what it could not judge. */
export interface LicenseCheck {
  readonly refusal: string | undefined;
  readonly note: string | undefined;
}

const CLEAR: LicenseCheck = { refusal: undefined, note: undefined };

function refused(refusal: string): LicenseCheck {
  return { refusal, note: undefined };
}

function refusalOf(problems: ReadonlyMap<string, LicenseProblem>): string {
  const lines = [...problems].map(([shown, { why }]) => `${shown}: ${why}`);
  const more = lines.length > LISTED ? `; and ${lines.length - LISTED} more` : '';
  const answers = [...new Set([...problems.values()].map(({ kind }) => LICENSE_ADVICE[kind]))];
  return `${LOCKFILE} brings in ${lines.length} package(s) whose license the team has not taken: ${lines.slice(0, LISTED).join('; ')}${more}. ${answers.join(' ')}`;
}

/** Judges the lockfile text `head` against the `base` one; undefined for a commit without the file. */
export function lockfileLicenseCheck(base: string | undefined, head: string | undefined, licenses: LicensesConfig): LicenseCheck {
  if (head === undefined || head === base) {
    return CLEAR;
  }
  const locked = lockedPackagesOf(head);
  if (locked === undefined) {
    return { refusal: undefined, note: `NOTE ${LOCKFILE} changed and lists no licenses (lockfile version 1, or not readable as one), so none was checked` };
  }
  const held = base === undefined ? NONE_HELD : lockedLicensesOf(base);
  const problems = new Map<string, LicenseProblem>();
  for (const { name, version, entry } of locked) {
    const problem = packageLicenseProblem({ name, version: version ?? '', license: declaredLicenseOf(entry) }, licenses, held);
    if (problem !== undefined) {
      const shown = version === undefined ? name : `${name}@${version}`;
      problems.set(SHOWABLE.test(shown) ? shown : 'a package whose name or version is not a valid one', problem);
    }
  }
  return problems.size === 0 ? CLEAR : refused(refusalOf(problems));
}

/** Judges what the commits `base..head` of the checkout at `dir` bring into its root package-lock.json; one git cannot read is refused. */
export function rangeLicenseCheck(git: Pick<MergeGit, 'filesAt'>, dir: string, base: string, head: string, licenses: LicensesConfig): LicenseCheck {
  const before = git.filesAt(dir, base, [LOCKFILE]);
  const after = git.filesAt(dir, head, [LOCKFILE]);
  if (before === undefined || after === undefined) {
    return refused(`could not read ${LOCKFILE} at both ends of the change, so the licenses it brings in are not checked`);
  }
  return lockfileLicenseCheck(before.get(LOCKFILE), after.get(LOCKFILE), licenses);
}
