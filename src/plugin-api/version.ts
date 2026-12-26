/**
 * The version of the surface an adapter is built against, as semver. Its major rises when a change breaks an
 * adapter, and the loader refuses one built for another major, so an old adapter never half-runs. Only the major
 * means anything: a new optional port member raises nothing, since the loader never reads the minor and every
 * adapter loads from teamrig's own tables, so two changes that each add one never edit the same line (T6541). The
 * member's own comment says what it adds. 1.0.0 broke: a hook event's `start`, teamrig's own kind of start, replaced
 * the host's raw `source` word. 2.0.0 broke: a host's session transcripts answer `resumeFileOf`, the transcript a
 * resume reads or undefined, in place of `fileIn`, a path whether or not the host wrote it. 3.0.0 broke: a host must
 * give what 2.x took as absent, its `moveFiles` port, its plugin's `rootVariable`, its paths' `userSetupExtras` and
 * `projectSetupExtras`, a status reading's `transcriptPath` and a search call's `linesNamePaths`, and must name the new
 * `driver` port, filled or not.
 */
export const API_VERSION = '3.0.0';

const SEMVER = /^(\d+)\.\d+\.\d+$/;

function majorOf(version: string): string | undefined {
  return SEMVER.exec(version)?.[1];
}

/** Whether `text` is a plain semver version (`1.4.0`). */
export function isApiVersion(text: string): boolean {
  return SEMVER.test(text);
}

/** Why an adapter built for `declared` cannot load into a teamrig whose plugin API is `current`; undefined when it can. */
export function apiVersionNotice(declared: string, current: string): string | undefined {
  const built = majorOf(declared);
  if (built === undefined) {
    return `its apiVersion ${JSON.stringify(declared)} is not a version like ${current}`;
  }
  return built === majorOf(current) ? undefined : `it is built for plugin API ${declared} and this teamrig has ${current}: their major versions differ`;
}
