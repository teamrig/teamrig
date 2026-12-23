import { isHostCopy } from "./host-copies-guard.js";
import { placeOfPath } from "./install-guard.js";
import { inPassRecordFolder } from "./pass-record-guard.js";
import { samePathKey } from "./path-spelling.js";
import { EXEC_LOG_FILE } from "./service-role-guard.js";
import { TEAM_CONFIG_FILE } from "./team-config-line.js";
/** What guarded place a real path is in, in words; undefined when it is in none. */
export async function guardedPlaceOf(real, env) {
    const place = await placeOfPath(real, env);
    if (place !== undefined) {
        return place.what;
    }
    const key = samePathKey(real, env.cwd, env.platform);
    if (EXEC_LOG_FILE.test(key)) {
        return "a team's exec log";
    }
    if (TEAM_CONFIG_FILE.test(key)) {
        return "a team's config";
    }
    if (await isHostCopy(real, env.cwd, env)) {
        return "a team's copies of its pinned terminal hosts";
    }
    return inPassRecordFolder(real) ? "the trees' pass records" : undefined;
}
