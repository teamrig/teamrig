import type { Files } from '../core/files.ts';
import { LOCKFILE } from '../merge/manifest.ts';
import { installCallOf } from './installs.ts';
import { declaredLicenseOf, heldLicensesOf, NONE_HELD, type HeldLicenses } from './licenses.ts';
import { modulesWriteOf } from './linked-modules.ts';
import { pathRules } from './local-bin.ts';
import { lockedPackagesOf } from './npm-lock.ts';
import { programsOf, type ProgramsContext } from './programs.ts';

/**
 * The licenses the project a line installs into already holds, by its package-lock.json, so the install guard does
 * not judge again what the team took before. What cannot be read holds nothing, so its packages are judged.
 */

/** The text of the lockfile in `dir` or the nearest folder above it, as a workspace package's is its root's; undefined for none, or one that cannot be read. */
async function lockTextAbove(files: Files, dir: string): Promise<string | undefined> {
  const rules = pathRules(dir);
  for (let at = rules.resolve(dir); ; at = rules.dirname(at)) {
    try {
      const text = await files.read(rules.join(at, LOCKFILE));
      if (text !== undefined) {
        return text;
      }
    } catch {
      return undefined;
    }
    if (rules.dirname(at) === at) {
      return undefined;
    }
  }
}

/** The licenses a lockfile's text records; none for a text that lists no packages. */
export function lockedLicensesOf(text: string): HeldLicenses {
  return heldLicensesOf((lockedPackagesOf(text) ?? []).map(({ name, version, entry }) => ({ name, version: version ?? '', license: declaredLicenseOf(entry) })));
}

/**
 * The licenses held by every project the line's readings install a named package into: a line that installs into two
 * folders holds what both do. A global install, or a folder only known when the line runs, holds nothing.
 */
export async function licensesHeldFor(readings: readonly string[], context: ProgramsContext, files: Files): Promise<HeldLicenses> {
  const installs = readings.flatMap((text) => programsOf(text, context)).filter((run) => (installCallOf(run)?.targets.length ?? 0) > 0);
  const folders = new Set(installs.map((run) => modulesWriteOf(run, context.home)?.dir));
  const each = await Promise.all(
    [...folders].map(async (dir) => {
      const text = dir === undefined ? undefined : await lockTextAbove(files, dir);
      return text === undefined ? NONE_HELD : lockedLicensesOf(text);
    }),
  );
  const [first = NONE_HELD, ...others] = each;
  return new Set([...first].filter((key) => others.every((held) => held.has(key))));
}
