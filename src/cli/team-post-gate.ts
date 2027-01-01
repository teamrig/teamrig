import { OFFER_SITES } from '../composition/offer-sites.ts';
import { teamReposOf } from '../composition/repo-visibility.ts';
import type { Roster } from '../config/roster.ts';
import { SecretScanner } from '../core/secrets.ts';
import { insideWordsOf } from '../issues/voice.ts';
import { postGate, type PostGate } from '../outside-text/post-gate.ts';
import { heldNameReader } from '../outside-text/withheld-names.ts';
import { publicWordsOf } from '../public-text/words.ts';
import type { FileLockRuntime } from './file-locks.ts';
import type { CliRuntime } from './runtime.ts';
import { withheldStoreOf, type LedgerTeam } from './withheld-ledger.ts';

/** What the gate reads of the team that posts. */
export interface GateTeam extends LedgerTeam {
  readonly roster: Pick<Roster, 'ids' | 'nameOf'>;
}

export type GateRuntime = FileLockRuntime & Pick<CliRuntime, 'out'>;

/**
 * The check of everything a team posts: it knows the team's sessions (T6877), the owner's own list (`publicText.words`,
 * less `publicText.allow`), the one list the exec guard's public-text check reads too (#3599), and what the outside
 * texts held back from the team offer (T7895). Every post may name the owners and names of the team's repositories.
 */
export async function teamPostGate(runtime: GateRuntime, team: GateTeam): Promise<PostGate> {
  const { roster, config } = team;
  const repos = teamReposOf(config);
  const held = await heldKeysFor(runtime, team);
  const nameIn = heldNameReader(OFFER_SITES);
  return postGate({
    scanner: new SecretScanner(config.register.secretPatterns),
    sessions: insideWordsOf(roster.ids.map((id) => ({ id, name: roster.nameOf(id) })), repos),
    owner: publicWordsOf([], repos, config.publicText),
    withheld: (text) => nameIn(text, held),
  });
}

/**
 * The keys of every name held now; none with `outsideText.hold` off. A damaged ledger stops no post, as the hold on
 * reading is the first layer and one broken file must not silence a team, but the writer is told of it.
 */
async function heldKeysFor(runtime: GateRuntime, team: GateTeam): Promise<ReadonlySet<string>> {
  if (!team.config.outsideText.hold) {
    return new Set();
  }
  const { entries, damaged } = await withheldStoreOf(runtime, team).read();
  if (damaged) {
    runtime.out.stderr(`WARN ${team.paths.withheldNames} could not be read whole, so a post may name what a held outside text offers: read such a thread again with issue show --comments to keep its names`);
  }
  return new Set(entries.flatMap(({ keys }) => keys));
}
