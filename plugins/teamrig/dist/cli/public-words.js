import { teamReposOf } from "../composition/repo-visibility.js";
import { publicWordsOf } from "../public-text/words.js";
import { rosterOf } from "./kit.js";
/**
 * The public-text list of a team (#3599): its roster's session words, less what its repositories show anyway, and the
 * owner's `publicText` words and allow list. The exec guard's check and `teamrig public-text check` read it alike.
 */
export async function teamPublicWordsOf(runtime, kit, config) {
    const roster = await rosterOf(runtime, kit, config);
    return publicWordsOf(roster.ids.map((id) => ({ id, name: roster.nameOf(id) })), teamReposOf(config), config.publicText);
}
