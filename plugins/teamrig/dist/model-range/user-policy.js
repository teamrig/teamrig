// The person's own model and effort range (T391, slice P2a): `<kit home>/policy.json`, outside every team folder, so
// it holds for every team that person runs and is never synced or committed. Its rules name no area, as an area is a
// session of one team; the project's rules in each team config sit above them.
import { join } from 'node:path';
import { errorMessage, isRecord } from "../core/guards.js";
import { ConfigReader } from "../config/reader.js";
import { readPolicyRules } from "../config/parse.js";
export const USER_POLICY_FILE_NAME = 'policy.json';
export function userPolicyPath(kitHome) {
    return join(kitHome, USER_POLICY_FILE_NAME);
}
/** The user's range file under `kitHome`; a missing one sets nothing, a broken one sets what it can and says why. */
export async function readUserPolicy(files, kitHome) {
    const text = await files.read(userPolicyPath(kitHome));
    if (text === undefined)
        return { rules: [], issues: [] };
    let raw;
    try {
        raw = JSON.parse(text);
    }
    catch (error) {
        return { rules: [], issues: [{ path: USER_POLICY_FILE_NAME, message: `is not valid JSON (${errorMessage(error)})` }] };
    }
    if (!isRecord(raw))
        return { rules: [], issues: [{ path: USER_POLICY_FILE_NAME, message: 'is not a JSON object' }] };
    const read = new ConfigReader();
    for (const key of Object.keys(raw)) {
        if (key !== 'rules')
            read.report(key, 'is no policy file key; it holds only rules');
    }
    const rules = readPolicyRules(read, raw, '', { allowed: false });
    return { rules, issues: read.issues };
}
