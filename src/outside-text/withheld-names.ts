import { textHash } from '../core/text-hash.ts';
import type { FlagKind, Known, Offer } from './flags.ts';
import { offerReader, shownName, type OfferSites } from './offers.ts';

/**
 * The names of the outside texts held back from the team, kept as keys, and the reader that finds one of them in a post.
 * A key is a hash, so what keeps the keys holds no word an outsider wrote. Both sides read names by the one offer reader,
 * so a package counts only where a post offers it: a held `npm install the` bars no sentence with `the` in it.
 */

/** An offer with a name to hold. */
export type HeldKind = Exclude<Offer['kind'], 'piped-download'>;

/** How much of the hash a key keeps: 64 bits, far more than chance needs to keep a team's names apart. */
const KEY_LENGTH = 16;

const PORT = /:\d+$/u;
const DOTTED_QUAD = /^\d{1,3}(?:\.\d{1,3}){3}$/u;

/** A post is read for every name it offers, the team's own too: only the keys tell which are held back. */
const NOTHING_KNOWN: Known = { repository: () => false, package: () => false, link: () => false };

function keyOf(kind: HeldKind, name: string): string {
  return textHash(JSON.stringify([kind, name.toLowerCase()])).slice(0, KEY_LENGTH);
}

/**
 * The keys of `names`, each as a flag of `kind` holds it. A link is held by its host alone, so one to a site whose
 * pages name repositories or packages is left out: a picture attached to a comment would bar every link to that site.
 */
export function heldKeys(kind: HeldKind, names: readonly string[], sites: OfferSites): readonly string[] {
  const held = kind === 'link' ? names.map((host) => host.replace(PORT, '')).filter((host) => !sites.readers.has(host.toLowerCase())) : names;
  return [...new Set(held.map((name) => keyOf(kind, name)))];
}

/** `host` and each domain it stands under, as a page of `cdn.evil.example` is one of `evil.example` too. */
function domainsOf(host: string): readonly string[] {
  if (DOTTED_QUAD.test(host)) {
    return [host];
  }
  const labels = host.split('.');
  return labels.map((_label, at) => labels.slice(at).join('.')).filter((domain, at) => at === 0 || domain.includes('.'));
}

function isHeld(kind: HeldKind, name: string, held: ReadonlySet<string>): boolean {
  const names = kind === 'link' ? domainsOf(name.replace(PORT, '')) : [name];
  return names.some((each) => held.has(keyOf(kind, each)));
}

const WORD = /[\p{L}\p{N}_.-]+/gu;
const OUTER_MARKS = /^[._-]+|(?<![._-])[._-]+$/gu;
const HOST = /^(?:[\p{L}\p{N}_-]+\.)+\p{L}[\p{L}\p{N}-]*$/u;
/** The longest name DNS takes. */
const MAX_HOST = 253;
/** What follows a host that is meant as an address: a path or a port. */
const ADDRESS_GOES_ON = /^(?:\/|:\d)/u;
/** Top-level domains that end a file's name too, so `README.md` in a sentence is a file and `readme.md/setup` a page. */
const FILE_ENDINGS: ReadonlySet<string> = new Set(['cc', 'md', 'mov', 'pl', 'ps', 'py', 'rs', 'sh', 'so', 'zip']);

/** A host as a link to it would name it: lower case, and a letter that is not Latin in the form DNS takes. */
function asLinked(host: string): string {
  const address = `https://${host}`;
  return URL.canParse(address) ? new URL(address).hostname : host;
}

/** The hosts `text` names with no scheme before them, which the offer reader takes for plain words. */
function plainHostsIn(text: string): readonly string[] {
  return [...text.matchAll(WORD)].flatMap((match) => {
    const word = match[0].replace(OUTER_MARKS, '');
    if (word.length > MAX_HOST || !(HOST.test(word) || DOTTED_QUAD.test(word))) {
      return [];
    }
    const end = match.index + match[0].length;
    const isFile = FILE_ENDINGS.has(word.slice(word.lastIndexOf('.') + 1).toLowerCase()) && !ADDRESS_GOES_ON.test(text.slice(end, end + 2));
    return isFile ? [] : [asLinked(word)];
  });
}

const CALLED: Readonly<Record<HeldKind, string>> = { repository: 'repository', package: 'package', link: 'site' };

/** Whether a flag of `kind` names something a post could pass on. */
export function isHeldKind(kind: FlagKind): kind is HeldKind {
  return Object.hasOwn(CALLED, kind);
}

/**
 * The name as a refusal tells it to the post's writer, without one that could carry more than a name. A site is told
 * without its port, as its key holds none.
 */
function told(kind: HeldKind, name: string): string {
  const shown = shownName(kind === 'link' ? name.replace(PORT, '') : name);
  return shown === undefined ? `a ${CALLED[kind]}` : `the ${CALLED[kind]} ${shown}`;
}

/** The first name of `text` whose key is in `held`, as a refusal tells it; undefined when it holds none. */
export type HeldNameReader = (text: string, held: ReadonlySet<string>) => string | undefined;

export function heldNameReader(sites: OfferSites): HeldNameReader {
  const offersIn = offerReader(sites);
  return (text, held) => {
    if (held.size === 0) {
      return undefined;
    }
    for (const offer of offersIn(text, NOTHING_KNOWN)) {
      if (offer.kind !== 'piped-download' && offer.name !== undefined && isHeld(offer.kind, offer.name, held)) {
        return told(offer.kind, offer.name);
      }
    }
    const host = plainHostsIn(text).find((each) => isHeld('link', each, held));
    return host === undefined ? undefined : told('link', host);
  };
}
