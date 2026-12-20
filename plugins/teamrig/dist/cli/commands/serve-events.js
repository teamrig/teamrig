import { ReachedFolders } from "../../core/reached-folders.js";
import { resolveKitHome } from "../../core/home.js";
import { followRequestOf, Looks } from "./events.js";
import { sourcesOf } from "./read.js";
import { queryArgsOf, queryRefusalOf } from "./serve-query.js";
/** The flags of `teamrig events` a query may give, each once and by the same name: every one but `--json`, which is implied, and `--publish`. */
export const EVENTS_QUERY_FLAGS = ['documents', 'team', 'session', 'owner', 'since', 'conversation', 'task', 'range', 'finished-within'];
const ACCEPTED = new Set(EVENTS_QUERY_FLAGS);
/**
 * `GET /api/events`' follow side: the query becomes the command line `events` would get, so every check and every
 * word of a refusal is `events`' own, then its sources are opened in the `kit` reach and looked at by the same
 * {@link Looks} `events` runs. As for a read, the service's own environment is never read for a flag.
 */
export function serveFollow(runtime) {
    return async (query) => {
        try {
            const request = followRequestOf(queryArgsOf('events', query, ACCEPTED), {});
            const reached = new ReachedFolders(runtime.files);
            const open = async () => {
                const { sources, scopeMoved } = await sourcesOf(request, { ...runtime, files: reached }, 'kit');
                return { sources, inboxes: new Map(), scopeMoved };
            };
            const looks = new Looks(runtime, reached, await open(), resolveKitHome(runtime.env, runtime.userHome), open);
            return {
                kind: 'looks',
                looks: {
                    due: () => looks.due(),
                    look: async () => (await looks.look()).revisions,
                    close: () => looks.close(),
                },
            };
        }
        catch (error) {
            return queryRefusalOf(error);
        }
    };
}
