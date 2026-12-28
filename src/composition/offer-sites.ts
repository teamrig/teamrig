import type { Registry, SiteName } from '../outside-text/flags.ts';
import { registryName } from '../outside-text/install-names.ts';
import type { OfferSites, SiteReader } from '../outside-text/offers.ts';

/** The sites whose links name a repository or a package, for the screen of outside text. */

export const GITHUB = 'github.com';
const GIST = 'gist.github.com';

/** First parts of a github.com path that are pages of the site, not an owner. */
const GITHUB_PAGES: ReadonlySet<string> = new Set([
  ...['about', 'advisories', 'apps', 'codespaces', 'collections', 'contact', 'customer-stories', 'enterprise', 'events', 'explore', 'features'],
  ...['issues', 'login', 'marketplace', 'new', 'notifications', 'organizations', 'orgs', 'pricing', 'pulls', 'search', 'security', 'settings'],
  ...['site', 'sponsors', 'stars', 'topics', 'trending', 'user-attachments', 'users'],
]);

function repository(host: string, owner: string | undefined, name: string | undefined): SiteName | undefined {
  if (owner === undefined || name === undefined) {
    return undefined;
  }
  return { kind: 'repository', name: `${host}/${owner}/${name.replace(/\.git$/iu, '')}`.toLowerCase() };
}

/** A commit's ID or a pull request's ref: GitHub serves a fork's commit under the repository it was forked from. */
const FORK_REF = /^(?:[\da-f]{7,40}(?:\.(?:zip|tar\.gz))?(?:$|\/)|refs\/pull\/|pull\/)/iu;

/**
 * A repository's file as raw content. One at a ref a fork can fill is no more the repository's own than an attachment
 * is, so it names nothing and is judged as a plain link.
 */
function rawContent(owner: string | undefined, name: string | undefined, ref: readonly string[]): SiteName | undefined {
  return FORK_REF.test(ref.join('/')) ? undefined : repository(GITHUB, owner, name);
}

function githubPage([owner, name, page, ...rest]: readonly string[]): SiteName | undefined {
  if (owner === undefined || GITHUB_PAGES.has(owner.toLowerCase())) {
    return undefined;
  }
  // `files/<number>` is what a commenter attached; `pull/<number>/files` is not.
  if (page === 'files') {
    return undefined;
  }
  return page === 'raw' || page === 'archive' ? rawContent(owner, name, rest) : repository(GITHUB, owner, name);
}

function githubApi([root, owner, name, page, ...rest]: readonly string[]): SiteName | undefined {
  if (root !== 'repos' || page === 'contents') {
    // The ref of `contents` stands in the query, which is not read here.
    return undefined;
  }
  return page === 'tarball' || page === 'zipball' ? rawContent(owner, name, rest) : repository(GITHUB, owner, name);
}

function gist([owner, id]: readonly string[]): SiteName | undefined {
  return owner === undefined ? undefined : { kind: 'repository', name: [GIST, owner, ...(id === undefined ? [] : [id])].join('/').toLowerCase() };
}

/** A GitLab project stands under any number of groups, and its own pages after `/-/`. */
function gitlabPage(path: readonly string[]): SiteName | undefined {
  const pages = path.indexOf('-');
  const project = pages === -1 ? path : path.slice(0, pages);
  return repository('gitlab.com', project.slice(0, -1).join('/') || undefined, project.at(-1));
}

function ownerAndName(host: string): SiteReader {
  return ([owner, name]) => repository(host, owner, name);
}

function packageNamed(registry: Registry, name: string | undefined): SiteName | undefined {
  return name === undefined || name === '' ? undefined : { kind: 'package', registry, name: registryName(registry, name) };
}

/** The package page of a registry that keeps them all under one first part. */
function packagePage(registry: Registry, folder: string): SiteReader {
  return ([first, name]) => (first === folder ? packageNamed(registry, name) : undefined);
}

function npmPackage([first, second]: readonly string[]): SiteName | undefined {
  return packageNamed('npm', first?.startsWith('@') === true && second !== undefined ? `${first}/${second}` : first);
}

/** An official image stands under `/_/`, any other under `/r/<owner>/`. */
function dockerPage([kind, first, second]: readonly string[]): SiteName | undefined {
  if (kind === '_') {
    return packageNamed('docker', first);
  }
  return kind === 'r' && first !== undefined && second !== undefined ? packageNamed('docker', `${first}/${second}`) : undefined;
}

/** A module's own page starts with its host; the site's other pages have no dot there. */
function goPage(path: readonly string[]): SiteName | undefined {
  if (path[0]?.includes('.') !== true || path.length < 2) {
    return undefined;
  }
  const module = path.join('/').replace(/@.*$/u, '');
  return path[0].toLowerCase() === GITHUB ? githubPage(module.split('/').slice(1)) : packageNamed('go', module);
}

export const OFFER_SITES: OfferSites = {
  readers: new Map<string, SiteReader>([
    [GITHUB, githubPage],
    ['raw.githubusercontent.com', ([owner, name, ...ref]) => rawContent(owner, name, ref)],
    ['codeload.github.com', ([owner, name, , ...ref]) => rawContent(owner, name, ref)],
    ['api.github.com', githubApi],
    [GIST, gist],
    ['gist.githubusercontent.com', gist],
    ['gitlab.com', gitlabPage],
    ['bitbucket.org', ownerAndName('bitbucket.org')],
    ['codeberg.org', ownerAndName('codeberg.org')],
    ['npmjs.com', ([first, ...name]) => (first === 'package' ? npmPackage(name) : undefined)],
    ['registry.npmjs.org', npmPackage],
    ['pypi.org', packagePage('pypi', 'project')],
    ['crates.io', packagePage('crates', 'crates')],
    ['pkg.go.dev', goPage],
    ['rubygems.org', packagePage('rubygems', 'gems')],
    ['hub.docker.com', dockerPage],
  ]),
  shorthandHosts: new Map([
    ['', GITHUB],
    ['github', GITHUB],
    ['gist', GIST],
    ['gitlab', 'gitlab.com'],
    ['bitbucket', 'bitbucket.org'],
  ]),
};
