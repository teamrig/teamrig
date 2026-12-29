import type { Known, Offer, SiteName } from './flags.ts';
import { installNamesIn, joinedLines, programOf, type InstallName } from './install-names.ts';

/**
 * What outside text offers its reader: links, packages and repositories to install, and downloads run as they arrive.
 * What the team already uses is asked of `Known`, and the sites that hold repositories and package pages come in as
 * data (`OfferSites`), so no site is named here.
 */

/** Reads the path of a link, decoded and split at its slashes; undefined for a page that names nothing of its own. */
export type SiteReader = (path: readonly string[]) => SiteName | undefined;

export interface OfferSites {
  /** Each site's reader by its host, lower case and without `www.`. */
  readonly readers: ReadonlyMap<string, SiteReader>;
  /** The host a short `owner/name` stands on, by the prefix written before it (`''` for none). */
  readonly shorthandHosts: ReadonlyMap<string, string>;
}

/** A name fit to stand in a flag: only the characters names are made of, so it carries no sentence and no markup. */
const SHOWN_NAME = /^[A-Za-z0-9@/._-]{1,80}$/u;

/** An offer's name as a flag may show it, undefined when the flag has to say that it is withheld. */
export function shownName(name: string | undefined): string | undefined {
  return name !== undefined && SHOWN_NAME.test(name) ? name : undefined;
}

/**
 * What follows a link's start, up to white space or a mark that closes a link in Markdown, HTML or a shell line; an
 * IPv6 host stands in brackets of its own.
 */
const TAIL = '(?:\\[[\\da-f:.]{2,45}\\])?[^\\s<>"\'`)\\]|]+';
const LINK_FORMS = [
  `https?:[\\\\/]+${TAIL}`,
  // Two letters at least, so a drive (`C:\\`) is no scheme.
  `[a-z][a-z\\d+.-]{1,20}:[\\\\/]{2,}${TAIL}`,
  // `git@host:owner/name`.
  '(?<![\\w.-])[\\w.-]{1,64}@(?<scpHost>(?:[\\w-]+\\.)+[a-z]{2,}):(?<scpPath>[\\w.~/-]*\\/[\\w.~/-]+)',
  // `//host/path` where Markdown or HTML holds a link's target.
  `(?<=(?:[("'=<]|\\]:)\\s{0,9})[\\\\/]{2}(?=[\\w-]+\\.)${TAIL}`,
  `(?<![\\w.-])www\\.(?=[\\w-]+\\.)${TAIL}`,
];

/** Every form of a link, a site's own host counting without a scheme too. */
function linkPattern(sites: OfferSites): RegExp {
  const hosts = [...sites.readers.keys()].map((host) => host.replaceAll('.', '\\.'));
  const bare = hosts.length === 0 ? [] : [`(?<![\\w.-])(?:${hosts.join('|')})(?::\\d+)?\\/${TAIL}`];
  return new RegExp([...LINK_FORMS, ...bare].join('|'), 'giu');
}

const SCHEME = /^[a-z][a-z\d+.-]*:(?=[\\/])/iu;
/** What stands before a link whose end is marked, so punctuation at its end is its own. */
const MARKED_START = /(?:\]\(\s*|[<"'`=])$/u;
/** How far before a link `MARKED_START` looks. */
const MARK_WIDTH = 12;
/** Matched from the first mark of a run only, so a long run costs no more than its length. */
const SENTENCE_END = /(?<![.,;:!?*])[.,;:!?*]+$/u;
const LOCAL_FILE_LINK = /^file:[\\/]{3}/iu;

/**
 * `written` as a URL, whatever its scheme: only the host and the path are judged, and a scheme a URL parser does not
 * know would leave its host as it was written (`git+https://HOST/`). Undefined when no program could open it.
 */
function urlOf(written: string): URL | undefined {
  const address = `https://${written.replace(SCHEME, '').replace(/^[\\/]+/u, '')}`;
  return URL.canParse(address) ? new URL(address) : undefined;
}

/** Each link of `text`, one that cannot be read as undefined. */
function linksIn(text: string, pattern: RegExp): ReadonlyArray<URL | undefined> {
  return [...text.matchAll(pattern)].flatMap((match) => {
    const { scpHost, scpPath } = match.groups ?? {};
    if (scpHost !== undefined && scpPath !== undefined) {
      return [urlOf(`${scpHost}/${scpPath}`)];
    }
    const marked = MARKED_START.test(text.slice(Math.max(0, match.index - MARK_WIDTH), match.index));
    const written = marked ? match[0] : match[0].replace(SENTENCE_END, '');
    return LOCAL_FILE_LINK.test(written) ? [] : [urlOf(written)];
  });
}

const LOOPBACK = /^(?:(?:.+\.)?localhost|127\.\d+\.\d+\.\d+|\[::1\])$/u;

/** The host as the sites are listed: without the dot that may end it and without `www.`; a port of its own stays. */
function siteHost(url: URL): string {
  return url.host.replace(/\.(?=$|:)/u, '').replace(/^www\./u, '');
}

/** The parts of a link's path; an encoded slash splits it as a plain one does. Undefined when it cannot be decoded. */
function pathOf(url: URL): readonly string[] | undefined {
  try {
    return decodeURIComponent(url.pathname).split('/').filter((part) => part !== '');
  } catch {
    return undefined;
  }
}

/** What a link names on one of `sites`, undefined for any other link. */
function siteNameOf(url: URL, sites: OfferSites): SiteName | undefined {
  const path = pathOf(url);
  return path === undefined ? undefined : sites.readers.get(siteHost(url))?.(path);
}

function unlessKnown(name: SiteName, known: Known): Offer | undefined {
  const isKnown = name.kind === 'repository' ? known.repository(name.name) : known.package(name.registry, name.name);
  return isKnown ? undefined : name;
}

/** The offer a link makes, or undefined for one to this machine or to what the team already uses. */
function linkOffer(url: URL | undefined, sites: OfferSites, known: Known): Offer | undefined {
  if (url === undefined) {
    return { kind: 'link', name: undefined };
  }
  const host = siteHost(url);
  if (LOOPBACK.test(url.hostname)) {
    return undefined;
  }
  const named = siteNameOf(url, sites);
  if (named !== undefined) {
    return unlessKnown(named, known);
  }
  return known.link(url) ? undefined : { kind: 'link', name: host };
}

/** An installed name as a link to it would name it: a repository with its host, a Go module by the site that holds it. */
function installedName(name: Exclude<InstallName, { readonly kind: 'link' }>, sites: OfferSites): SiteName {
  if (name.kind === 'repository') {
    const host = sites.shorthandHosts.get(name.prefix);
    return { kind: 'repository', name: host === undefined ? `${name.prefix}:${name.name}` : `${host}/${name.name}` };
  }
  const url = name.registry === 'go' ? urlOf(name.name) : undefined;
  return (url === undefined ? undefined : siteNameOf(url, sites)) ?? name;
}

const DOWNLOADER = /\b(?:curl|wget|aria2c|iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring)\b/iu;
/** A download inside a substitution: `<(curl`, `$(curl`. */
const SUBSTITUTED_DOWNLOAD = /[<$]\(\s*(?:curl|wget|aria2c)\b/iu;
const POWERSHELL_EVAL = /\b(?:iex|invoke-expression)\b/iu;
/** Programs that run the text they are given. */
const RUNNER = /^(?:(?:ba|z|da|a|k|fi|c|tc)?sh|pwsh|powershell|cmd|iex|invoke-expression|python[\d.]*|node|bun|deno|perl|ruby|php)$/u;
/** Words that take a substitution's text and run it, as a runner does. */
const SHELL_EVAL: ReadonlySet<string> = new Set(['source', 'eval', '.']);
/** Words that start another program, so the one after them is meant. */
const PREFIX_PROGRAMS: ReadonlySet<string> = new Set(['sudo', 'doas', 'env', 'command', 'exec', 'nohup', 'time']);
/** What parts the words of a shell line. */
const WORD_GAP = /[\s;&<>()|"'`]+/u;
/** How much of a line before a substitution is looked at for the program that runs it. */
const RUNNER_REACH = 200;

function shellWords(text: string): readonly string[] {
  return text.split(WORD_GAP).filter((word) => word !== '');
}

/** Whether a part of a pipe hands what it reads to a program that runs it. */
function startsRunner(part: string): boolean {
  const program = shellWords(part.slice(0, RUNNER_REACH)).find((word) => !word.startsWith('-') && !/^\w+=/u.test(word) && !PREFIX_PROGRAMS.has(programOf(word)));
  return program !== undefined && RUNNER.test(programOf(program));
}

function runsDownload(line: string): boolean {
  const parts = line.split('|');
  const download = parts.findIndex((part) => DOWNLOADER.test(part));
  if (download === -1) {
    return false;
  }
  if (parts.slice(download + 1).some(startsRunner)) {
    return true;
  }
  const evaluated = line.search(POWERSHELL_EVAL);
  if (evaluated !== -1 && DOWNLOADER.test(line.slice(evaluated))) {
    return true;
  }
  const substituted = line.search(SUBSTITUTED_DOWNLOAD);
  const before = substituted === -1 ? [] : shellWords(line.slice(Math.max(0, substituted - RUNNER_REACH), substituted));
  return before.some((word) => SHELL_EVAL.has(word) || RUNNER.test(programOf(word)));
}

/** A word that may be what a download fetches: a scheme, or a host's dot. A downloader needs no scheme before a host. */
const FETCHED = /:[\\/]{2}|[a-z\d]\.[a-z\d]/iu;

/**
 * Whether `line` runs a download the team does not already use. Every word that may be an address has to be known, so
 * a known link beside an unknown host clears nothing, nor does a line whose address stands in a variable.
 */
function offersPipedDownload(line: string, sites: OfferSites, known: Known): boolean {
  if (!runsDownload(line)) {
    return false;
  }
  const fetched = shellWords(line).filter((word) => !word.startsWith('-') && FETCHED.test(word));
  return fetched.length === 0 || fetched.some((word) => linkOffer(urlOf(word), sites, known) !== undefined);
}

function keyOf(offer: Offer): string {
  return JSON.stringify([offer.kind, 'registry' in offer ? offer.registry : '', 'name' in offer ? (offer.name ?? '') : '']);
}

/** Each offer once, in order, without the ones `known` cleared. */
function distinct(offers: ReadonlyArray<Offer | undefined>): readonly Offer[] {
  return [...new Map(offers.filter((offer) => offer !== undefined).map((offer) => [keyOf(offer), offer])).values()];
}

/** Reads the offers of a text, what `known` holds left out. */
export type OfferReader = (text: string, known: Known) => readonly Offer[];

/** Reads over `sites` what the commands of a text would have its reader run: what an install names, by name or by link, and a piped download. */
export function commandOfferReader(sites: OfferSites): OfferReader {
  const pattern = linkPattern(sites);
  return (text, known) =>
    distinct([
      ...installNamesIn(text).flatMap((name) =>
        name.kind === 'link' ? linksIn(name.written, pattern).map((link) => linkOffer(link, sites, known)) : [unlessKnown(installedName(name, sites), known)],
      ),
      ...(joinedLines(text).some((line) => offersPipedDownload(line.text, sites, known)) ? [{ kind: 'piped-download' } as const] : []),
    ]);
}

/** Reads over `sites` every offer of a text: each link it holds, and what its commands would have its reader run. */
export function offerReader(sites: OfferSites): OfferReader {
  const pattern = linkPattern(sites);
  const commandOffersIn = commandOfferReader(sites);
  return (text, known) => distinct([...linksIn(text, pattern).map((link) => linkOffer(link, sites, known)), ...commandOffersIn(text, known)]);
}
