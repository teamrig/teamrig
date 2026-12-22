import { posix, win32 } from 'node:path';

/**
 * The state files only the teamrig CLI writes, as sets of places: each set is built by the module whose files they
 * are, from the same paths that module writes them at, so a guard of them cannot drift from where they are. The state
 * write guard (src/hooks/delivery-write-guard.ts) refuses a session's file tool writing a place of any set.
 */

/** Places of the kit's state, each as {@link writePlaceOf} spells it. */
export interface WritePlaces {
  /** Folders held with everything in them. */
  readonly folders: readonly string[];
  /** Files held by their own name. */
  readonly files: readonly string[];
  /** Files held with every file beside them named `<file>.<more>` (a lock's line, tabs, turns). */
  readonly stems: readonly string[];
}

/** One module's places with the words a refusal of a write there uses. */
export interface StateWriteSet extends WritePlaces {
  /** The guard's name in its refusal, such as `delivery guard`. */
  readonly guard: string;
  /** What a file of the set is, after the path it names: `a file of the delivery queue`. */
  readonly what: string;
  /** Why only teamrig writes them, and what to do instead. */
  readonly why: string;
}

/** A path as places are compared: one slash, `.` and `..` resolved, any case (Windows paths are case-blind). */
export function writePlaceOf(path: string): string {
  return posix.normalize(path.replaceAll('\\', '/')).replace(/\/+$/, '').toLowerCase();
}

/** Whether `path`, absolute, is one of `places`. */
export function isWritePlace(path: string, places: WritePlaces): boolean {
  const place = writePlaceOf(path);
  return (
    places.folders.some((folder) => place.startsWith(`${folder}/`)) ||
    places.files.includes(place) ||
    places.stems.some((stem) => place === stem || place.startsWith(`${stem}.`))
  );
}

/** A written path made absolute: a relative one from the call's folder. */
export function absoluteWriteOf(path: string, cwd: string | undefined): string {
  return win32.isAbsolute(path) || posix.isAbsolute(path) || cwd === undefined ? path : `${cwd}/${path}`;
}
