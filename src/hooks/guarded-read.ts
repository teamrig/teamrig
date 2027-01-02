import { isHostCopy } from './host-copies-guard.ts';
import { placeOfPath, type PlacesEnv } from './install-guard.ts';
import { OWNER_PROOF_FILE } from './owner-proof-files-guard.ts';
import { inPassRecordFolder } from './pass-record-guard.ts';
import { samePathKey } from './path-spelling.ts';
import { EXEC_LOG_FILE } from './service-role-guard.ts';
import { TEAM_CONFIG_FILE } from './team-config-line.ts';

/**
 * The places a session reads with `teamrig view` (T7703, security verdict option C): the files the install, service-role,
 * host-copies, owner proof and pass-record guards keep a session's shell line from naming at all, since a line's writes cannot be told
 * from its reads. Each is judged by the guard's own predicate, on the path's real path, so a link in a place that leads
 * out of it reads as where it leads. A path in none of them is no place of `view`'s, a private file included.
 */

/** What judging a real path needs: how paths compare, the install guard's places and the team's config file. */
export interface GuardedReadEnv extends PlacesEnv {
  /** The session's team config, whose kit home holds every team's folder; undefined when there is none. */
  readonly configPath: string | undefined;
}

/** What guarded place a real path is in, in words; undefined when it is in none. */
export async function guardedPlaceOf(real: string, env: GuardedReadEnv): Promise<string | undefined> {
  const place = await placeOfPath(real, env);
  if (place !== undefined) {
    return place.what;
  }
  const key = samePathKey(real, env.cwd, env.platform);
  if (EXEC_LOG_FILE.test(key)) {
    return "a team's exec log";
  }
  if (OWNER_PROOF_FILE.test(key)) {
    return "a team's owner proofs";
  }
  if (TEAM_CONFIG_FILE.test(key)) {
    return "a team's config";
  }
  if (await isHostCopy(real, env.cwd, env)) {
    return "a team's copies of its pinned terminal hosts";
  }
  return inPassRecordFolder(real) ? "the trees' pass records" : undefined;
}
