import { CHAT_WRITE_WHY } from "../chat/places.js";
import { samePathKey } from "./path-spelling.js";
import { namesTeamFolder } from "./team-folder-line.js";
/**
 * Whether a session's shell line may write in a team's chat folder (#2806), for the service-role guard: what the
 * outbox there holds goes to the user in the lead's name. The state write guard holds the same folder against the file
 * tools from the team's real paths (src/chat/places.ts); a shell line is held by the folder's usual place,
 * `teams/<team>/state/chat`. `chat` is a common folder name, so alone it counts only where a team's state folder is.
 */
/** A team's chat folder: `state/chat` in a shell line, either slash, the trailing dots Windows drops included. */
const CHAT_FOLDER = {
    path: /(?:^|\/)teams\/+[^/]+\/+state\/+chat(?:[/:]|$)/i,
    word: /(?<![\w.-])state[\\/]+(?:\.[\\/]+)*chat(?![\w-]|\.+[\w-])/i,
};
/** `chat` as a path segment of its own, which names the folder from a team's state folder. */
const CHAT_BARE = /(?<![\w.-])chat(?![\w-]|\.+[\w-])/i;
/** A team's state folder or one inside it, on a path in its compare form. */
const IN_STATE = /(?:^|\/)teams\/+[^/]+\/+state(?:\/|$)/i;
/** A team's state folder named in a shell line, either slash, a trailing one too, but no file or folder inside it. */
const STATE_WORD = /(?<![\w.-])teams[\\/]+[^\\/\s'"`;&|]+[\\/]+state(?![\w.-]|[\\/]+[\w.-])/i;
/**
 * True when a shell line may write in a team's chat folder: one run from inside it, one naming `state/chat` with a
 * team's folder in reach, or one naming `chat` from a team's state folder, which it runs in or names, as a line that
 * changes into it first. `texts` are the line and its readings.
 */
export function namesChatFolder(texts, cwd, env) {
    if (namesTeamFolder(CHAT_FOLDER, texts, cwd, env)) {
        return true;
    }
    if (!texts.some((text) => CHAT_BARE.test(text))) {
        return false;
    }
    return IN_STATE.test(samePathKey(cwd, env.cwd, env.platform)) || texts.some((text) => STATE_WORD.test(text));
}
export function chatFolderRefusalOf(reach) {
    return `teamrig chat guard: ${reach}. ${CHAT_WRITE_WHY}`;
}
