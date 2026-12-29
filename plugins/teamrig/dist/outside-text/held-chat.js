import { unheldReason, withReads } from "./held-port.js";
/**
 * The `connector`'s chat as the core is given it. A page of replies has no failed kind, so a poll that gives a reply
 * it did not hold rejects, as one that cannot reach the app does.
 */
export function heldChat(connector, chat) {
    return withReads(chat, {
        poll: async (cursor) => {
            const page = await chat.poll(cursor);
            const reason = unheldReason(connector, page.replies.map(({ text }) => ["a reply's text", text]));
            if (reason !== undefined) {
                throw new Error(reason);
            }
            return page;
        },
    });
}
