import type { ChatPort } from '../plugin-api/chat.ts';
import { unheldReason, withReads, type GivenText } from './held-port.ts';

/**
 * The `connector`'s chat as the core is given it. A page of replies has no failed kind, so a poll that gives a reply
 * it did not hold rejects, as one that cannot reach the app does.
 */
export function heldChat(connector: string, chat: ChatPort): ChatPort {
  return withReads(chat, {
    poll: async (cursor) => {
      const page = await chat.poll(cursor);
      const reason = unheldReason(connector, page.replies.map(({ text }): GivenText => ["a reply's text", text]));
      if (reason !== undefined) {
        throw new Error(reason);
      }
      return page;
    },
  });
}
