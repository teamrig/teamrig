import type { KitConfig } from '../config/types.ts';
import { ID_PATTERN } from '../core/ids.ts';
import { STAMP_MARKER, stampMarker, stampOf } from '../core/stamp-read.ts';
import { STAMP_LINK } from '../core/stamp.ts';
import type { GithubRepos } from '../hooks/gh-write-refusals.ts';
import type { TextReading } from '../issues/read.ts';
import type { Known, OutputForm, Screened, Screens } from '../outside-text/flags.ts';
import { outputReader, outsideReader } from '../outside-text/gateway.ts';
import type { OutsideText } from '../outside-text/outside-text.ts';
import { rawScreen, textScreen } from '../outside-text/screen.ts';
import { commentsIn } from '../outside-text/unseen.ts';
import { ourLogins } from '../sync/trust.ts';
import type { ShippedHosts } from './host-ports.ts';
import { GITHUB, OFFER_SITES } from './offer-sites.ts';

/** teamrig's own repository, which the footer of every text teamrig posts links to, with its host. */
const STAMP_REPOSITORY = STAMP_LINK.replace(/^https:\/\//u, '');

/**
 * What the team already uses: teamrig itself and, as its config tells, its own repositories, with the links an AI CLI
 * writes in what it posts (`links`), each known only whole, as the CLI writes it; for now no package and no site.
 */
function knownOf(repos: readonly string[], links: readonly string[]): Known {
  const names = new Set([STAMP_REPOSITORY, ...repos.map((repo) => `${GITHUB}/${repo}`)].map((name) => name.toLowerCase()));
  const ownLinks = new Set(links);
  return { repository: (name) => names.has(name), package: () => false, link: (url) => ownLinks.has(url.href) };
}

/**
 * The stamp comments `text` may carry unflagged: the marker with no team, and the one that names a team in its last comment,
 * where a footer stands, whichever team that is. One name for a text, no longer than a team's id: a second, or a longer
 * one, could spell words a person does not see on the page. The stamp is read in that comment alone, since its pattern
 * takes far too long on a whole text of blank lines.
 */
function stampCommentsOf(text: string): ReadonlySet<string> {
  const stamp = stampOf(`<!-- ${commentsIn(text).at(-1) ?? ''} -->`);
  const team = stamp.kind === 'stamped' && stamp.team !== undefined && ID_PATTERN.test(stamp.team) ? stamp.team : undefined;
  return new Set([STAMP_MARKER, stampMarker(team)].flatMap(commentsIn));
}

/** The screens for texts that may speak to any of the AI CLIs in `hosts`, and what they know of a team with `repos`. */
function screeningOf(repos: readonly string[], hosts: ShippedHosts): { readonly screens: Screens; readonly known: Known } {
  const shipped = Object.values(hosts);
  const links = shipped.flatMap((host) => host.ownLinks ?? []);
  const names = shipped.map((host) => host.name);
  return { screens: { text: textScreen(OFFER_SITES, names), raw: rawScreen(OFFER_SITES, names) }, known: knownOf(repos, links) };
}

/** How a command reads the texts of an issue it shows, by the team's config and the AI CLIs teamrig ships with. */
export function textReadingOf({ github }: { readonly github: Pick<KitConfig['github'], 'owners' | 'repos'> }, hosts: ShippedHosts): TextReading {
  const { screens, known } = screeningOf(github.repos, hosts);
  return { read: outsideReader(screens.text), team: ourLogins(github), known, ownComments: stampCommentsOf };
}

/** Reads what a program printed of a tracker, in the form its call asked for. */
export type OutputReading = (output: OutsideText, form: OutputForm) => Screened;

/**
 * How a command that hands on a program's output reads it, for the team that works on `github`: outside a team, or where
 * the config did not load, no repository is known. The output names no author teamrig could check, so all of it is read
 * as an outsider's.
 */
export function outputReadingOf(github: GithubRepos, hosts: ShippedHosts): OutputReading {
  const { screens, known } = screeningOf(github.kind === 'repos' ? [...github.repos] : [], hosts);
  const read = outputReader(screens);
  return (output, form) => read(output, form, { author: 'outside', ownComments: stampCommentsOf, known });
}
