import type { KitConfig } from '../config/types.ts';
import { STAMP_LINK, STAMP_MARKER } from '../core/stamp.ts';
import type { TextReading } from '../issues/read.ts';
import { outsideReader } from '../outside-text/gateway.ts';
import type { Known } from '../outside-text/offers.ts';
import { textScreen } from '../outside-text/screen.ts';
import { commentsIn } from '../outside-text/unseen.ts';
import { ourLogins } from '../sync/trust.ts';
import type { ShippedHosts } from './host-ports.ts';
import { GITHUB, OFFER_SITES } from './offer-sites.ts';

/** teamrig's own repository, which the footer of every text teamrig posts links to, with its host. */
const STAMP_REPOSITORY = STAMP_LINK.replace(/^https:\/\//u, '');

/** What the team already uses: teamrig itself and, as its config tells, its own repositories; for now no package and no site. */
function knownOf(repos: readonly string[]): Known {
  const names = new Set([STAMP_REPOSITORY, ...repos.map((repo) => `${GITHUB}/${repo}`)].map((name) => name.toLowerCase()));
  return { repository: (name) => names.has(name), package: () => false, link: () => false };
}

/** How a command reads the texts of an issue it shows, by the team's config and the AI CLIs teamrig ships with. */
export function textReadingOf({ github }: { readonly github: Pick<KitConfig['github'], 'owners' | 'repos'> }, hosts: ShippedHosts): TextReading {
  const assistants = Object.values(hosts).map((host) => host.name);
  return { read: outsideReader(textScreen(OFFER_SITES, assistants)), team: ourLogins(github), known: knownOf(github.repos), ownComments: new Set(commentsIn(STAMP_MARKER)) };
}
