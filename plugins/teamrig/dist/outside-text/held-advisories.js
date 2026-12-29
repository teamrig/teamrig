import { heldOrFailed, withReads } from "./held-port.js";
/** The `connector`'s advisories as the core is given them: a read with a summary it did not hold ends as failed. */
export function heldAdvisories(connector, advisories) {
    return withReads(advisories, {
        openAdvisories: async (repo) => {
            const read = await advisories.openAdvisories(repo);
            return heldOrFailed(connector, read, read.kind === 'read' ? read.advisories.map(({ summary }) => ["an advisory's summary", summary]) : []);
        },
    });
}
