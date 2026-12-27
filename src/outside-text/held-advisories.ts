import type { Advisories, AdvisoryComment } from '../issues/advisories.ts';
import { heldOrFailed, withReads, type GivenText } from './held-port.ts';

function commentTexts(comments: readonly AdvisoryComment[]): GivenText[] {
  return comments.map(({ body }): GivenText => ["a comment in an advisory's thread", body]);
}

/** The `connector`'s advisories as the core is given them: a read with a summary or a comment it did not hold ends as failed. */
export function heldAdvisories(connector: string, advisories: Advisories): Advisories {
  return withReads(advisories, {
    openAdvisories: async (repo) => {
      const read = await advisories.openAdvisories(repo);
      return heldOrFailed(connector, read, read.kind === 'read' ? read.advisories.map(({ summary }): GivenText => ["an advisory's summary", summary]) : []);
    },
    readThread: async (...asked) => {
      const read = await advisories.readThread(...asked);
      return heldOrFailed(connector, read, read.kind === 'read' ? commentTexts(read.comments) : []);
    },
    readAnswer: async (...asked) => {
      const read = await advisories.readAnswer(...asked);
      return heldOrFailed(connector, read, read.kind === 'read' ? commentTexts([read.comment]) : []);
    },
  });
}
