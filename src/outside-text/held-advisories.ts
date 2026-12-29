import type { Advisories } from '../issues/advisories.ts';
import { heldOrFailed, withReads, type GivenText } from './held-port.ts';

/** The `connector`'s advisories as the core is given them: a read with a summary it did not hold ends as failed. */
export function heldAdvisories(connector: string, advisories: Advisories): Advisories {
  return withReads(advisories, {
    openAdvisories: async (repo) => {
      const read = await advisories.openAdvisories(repo);
      return heldOrFailed(connector, read, read.kind === 'read' ? read.advisories.map(({ summary }): GivenText => ["an advisory's summary", summary]) : []);
    },
  });
}
