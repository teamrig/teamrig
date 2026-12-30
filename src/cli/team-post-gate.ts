import { teamReposOf } from '../composition/repo-visibility.ts';
import type { Roster } from '../config/roster.ts';
import type { KitConfig } from '../config/types.ts';
import type { SecretScanner } from '../core/secrets.ts';
import { insideWordsOf } from '../issues/voice.ts';
import { postGate, type PostGate } from '../outside-text/post-gate.ts';
import { publicWordsOf } from '../public-text/words.ts';

/**
 * The check of everything a team posts: it knows the team's sessions (T6877) and the owner's own list
 * (`publicText.words`, less `publicText.allow`), the one list the exec guard's public-text check reads too (#3599).
 * Every post may name the owners and names of the team's repositories.
 */
export function teamPostGate(roster: Pick<Roster, 'ids' | 'nameOf'>, config: KitConfig, scanner: SecretScanner): PostGate {
  const repos = teamReposOf(config);
  return postGate({
    scanner,
    sessions: insideWordsOf(roster.ids.map((id) => ({ id, name: roster.nameOf(id) })), repos),
    owner: publicWordsOf([], repos, config.publicText),
    // Nothing records yet what a held back text names: T7895 fills this set.
    withheld: new Set(),
  });
}
