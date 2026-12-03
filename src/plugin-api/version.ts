/**
 * The version of the surface an adapter is built against, as semver. Its major rises when a change breaks an
 * adapter, and the loader refuses one built for another major, so an old adapter never half-runs. Its minor rises
 * with an optional field a declaration may use (0.2.0: `steps` and `terms`; 0.3.0: a tracker's `search` and a
 * thread's `title`; 0.4.0: a usage meter's `transcriptWeekReading`; 0.5.0: a session launcher's
 * `restrictionReading`; 0.6.0: a host's paths may answer undefined for a place the host does not have; 0.7.0: a
 * tracker's `reopen`; 0.8.0: a hook bridge's `unreadable`; 0.9.0: a code host's `changedFiles`; 0.10.0: a tracker's
 * `clocks`; 0.11.0: a connector's `levelNames`; 0.12.0: a hook bridge's `inputRewrite` and the `rewrite` verdict;
 * 0.13.0: a tracker's `threadReads`; 0.14.0: a session launcher's `restrictions`; 0.15.0: a tracker's `renames`;
 * 0.16.0: a tracker's link add may end `refused`, one link turned down while the rest may go),
 * which a teamrig of the same major but an older minor leaves unread. 1.0.0 broke: a hook event's `start`, teamrig's
 * own kind of start, replaced the host's raw `source` word, which an adapter built for 0.x would still set. 1.1.0: a
 * terminal's `place`; 1.2.0: its place's `windowClass`. 2.0.0 broke: a host's session transcripts answer
 * `resumeFileOf`, the transcript a resume reads or undefined, in place of `fileIn`, a path whether or not the host
 * wrote it, which a 1.x adapter still offers. 2.1.0: a hook bridge's `hookParent`; 2.2.0: a session launcher's
 * `configEffort`; 2.3.0: a session launcher's `configPins`; 2.4.0: a hook bridge's `toolEndText`; 2.6.0: a
 * connector's deps' `signIn`, a browser sign-in's lock, loopback listener and URL opener.
 */
export const API_VERSION = '2.6.0';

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
