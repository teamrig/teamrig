import type { KitConfig } from '../config/types.ts';
import type { TextReading } from '../issues/read.ts';
import { outsideReader } from '../outside-text/gateway.ts';
import type { Known } from '../outside-text/offers.ts';
import { textScreen } from '../outside-text/screen.ts';
import { ourLogins } from '../sync/trust.ts';
import type { ShippedHosts } from './host-ports.ts';
import { GITHUB, OFFER_SITES } from './offer-sites.ts';

/** What the team already uses, as its config tells: its own repositories, and for now no package and no site. */
function knownOf(repos: readonly string[]): Known {
  const names = new Set(repos.map((repo) => `${GITHUB}/${repo}`.toLowerCase()));
  return { repository: (name) => names.has(name), package: () => false, link: () => false };
}

/** How a command reads the texts of an issue it shows, by the team's config and the AI CLIs teamrig ships with. */
export function textReadingOf({ github }: { readonly github: Pick<KitConfig['github'], 'owners' | 'repos'> }, hosts: ShippedHosts): TextReading {
  const assistants = Object.values(hosts).map((host) => host.name);
  return { read: outsideReader(textScreen(OFFER_SITES, assistants)), team: ourLogins(github), known: knownOf(github.repos) };
}
