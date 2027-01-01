/**
 * The update check behind the tab's update band (T2466): whether a newer teamrig or teamrig-pane than the installed
 * one is published in its marketplace. At most once per CHECK_EVERY_MS, across every tab of the machine, it asks each
 * marketplace for its newest commit; the answer, and the versions read from it, are kept in the kit home's
 * `updates/check.json`, so every other look reads the file only. A tab claims the check by writing its time before the
 * network is asked, so tabs that look together ask once. A marketplace that cannot be asked (offline, no access) keeps
 * what was known, and no band shows: a failed check stays quiet until the next one, and why it read no version is kept
 * beside the answer (`unread`, T5376) for `doctor` to tell.
 *
 * A cloned marketplace (github, git, url) is asked through a bare repository teamrig keeps for it, never Claude Code's
 * own clone: `git ls-remote` of the clone's `origin` names the newest commit of the branch the clone is on (under
 * 2 s), and only a commit not seen before is fetched, one commit deep and without file contents
 * (`--filter=blob:none`), so the two files read are the only contents downloaded (about 4 s and 160 KB on 11-11).
 * A plugin a `git-subdir` entry installs from a branch of the same repository (`release`, `preview`: T5133) is read
 * on that branch the same way, since main runs ahead of every release channel. A plugin whose entry names another
 * repository is read where the host installs it from, that repository, through a bare repository of its own: a
 * marketplace cloned under a repository's old name (moved to another owner: T5374) names it so too. `git gc
 * --prune=now` then drops the fetched objects, so the repository never grows. A directory marketplace is read in place.
 */
import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { isRecord } from '../core/guards.ts';
import { compareVersions, parseVersion } from '../core/release-version.ts';
import type { HostPlugin, MarketplaceSource } from '../ports/host/index.ts';
import { channelOf, isBranchName, MARKETPLACE_FILE, pluginFilePath, pluginSourceOf, pluginVersionOf, sameRepository, trackedInstallsOf, type PluginSource, type TrackedInstall } from './sources.ts';
import { isUnreadReason, unreadAll, type UnreadPlugins, type UnreadReason } from './unread.ts';

/** How often the network is asked at most, across every tab of the machine. */
export const CHECK_EVERY_MS = 6 * 60 * 60_000;

/** A newer version of a plugin than the one installed, published in its marketplace. */
export interface UpdateNotice {
  readonly plugin: string;
  readonly marketplace: string;
  readonly installed: string;
  readonly newest: string;
  /** The release channel the newest version was read on (`stable`, `preview`); absent off a channel's branch. */
  readonly channel?: string;
}

/**
 * What one marketplace published at its newest commit: the commit (empty for a directory), the commit of each branch a
 * plugin was read on, each tracked plugin's version, and the release channel each one was read on, if any.
 */
export interface Published {
  readonly sha: string;
  readonly refs: Readonly<Record<string, string>>;
  readonly versions: Readonly<Record<string, string>>;
  readonly channels: Readonly<Record<string, string>>;
  /** The commit each plugin read from another repository than the marketplace's was read at, by plugin. */
  readonly remotes: Readonly<Record<string, string>>;
}

/** An installed plugin whose published version the last check did not read, and why: a newer one can be out unseen. */
export interface UnreadUpdate {
  readonly plugin: string;
  readonly marketplace: string;
  readonly installed: string;
  readonly reason: UnreadReason;
  readonly checkedAt: number;
}

/**
 * The kept state: the last network check, what each marketplace published then, why a plugin's version was not read, by
 * marketplace, and the versions the person dismissed.
 */
export interface CheckState {
  readonly checkedAt: number | undefined;
  readonly published: Readonly<Record<string, Published>>;
  readonly unread: Readonly<Record<string, UnreadPlugins>>;
  readonly dismissed: Readonly<Record<string, string>>;
}

/** Runs git in a folder: its stdout when it exits 0, else undefined (not installed, offline, no access, its time limit). */
export interface UpdateGit {
  run(cwd: string, args: readonly string[]): Promise<string | undefined>;
}

/** Where the check reads and keeps its files. */
export interface UpdatePaths {
  /** The host's plugins folder, which holds its plugin list and its marketplace list. */
  readonly pluginsFolder: string;
  /** The kit home's `updates` folder: check.json and a bare repository per cloned marketplace. */
  readonly updatesFolder: string;
}

export interface UpdateCheckDeps {
  readonly files: Files;
  readonly git: UpdateGit;
  readonly paths: UpdatePaths;
  /** The host's plugin port: the names of its two lists, and what they hold. */
  readonly plugin: Pick<HostPlugin, 'listFile' | 'marketplacesFile' | 'installs' | 'marketplaceSource'>;
  now(): number;
}

/** What a look at the kept answer needs: no git, and nothing written. */
export type UpdateLook = Pick<UpdateCheckDeps, 'files' | 'paths' | 'plugin'>;

const STATE_FILE = 'check.json';
const EMPTY: CheckState = { checkedAt: undefined, published: {}, unread: {}, dismissed: {} };

function textRecord(value: unknown): Readonly<Record<string, string>> {
  if (!isRecord(value)) {
    return {};
  }
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

function publishedRecord(value: unknown): Readonly<Record<string, Published>> {
  if (!isRecord(value)) {
    return {};
  }
  const entries: [string, Published][] = [];
  for (const [name, entry] of Object.entries(value)) {
    // An entry with no `refs` was kept before plugins were read on their branches (T5133): read it again.
    if (isRecord(entry) && typeof entry['sha'] === 'string' && isRecord(entry['refs'])) {
      entries.push([name, { sha: entry['sha'], refs: textRecord(entry['refs']), versions: textRecord(entry['versions']), channels: textRecord(entry['channels']), remotes: textRecord(entry['remotes']) }]);
    }
  }
  return Object.fromEntries(entries);
}

/** The kept reasons, leaving out a code this teamrig does not know; none in a file kept before they were (T5376). */
function unreadRecord(value: unknown): Readonly<Record<string, UnreadPlugins>> {
  if (!isRecord(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).map(([marketplace, plugins]) => [
      marketplace,
      Object.fromEntries(Object.entries(isRecord(plugins) ? plugins : {}).filter((entry): entry is [string, UnreadReason] => isUnreadReason(entry[1]))),
    ]),
  );
}

/** The kept state; a missing file, or one of another shape, as nothing known. */
export function parseCheckState(text: string | undefined): CheckState {
  let value: unknown;
  try {
    value = text === undefined ? undefined : JSON.parse(text);
  } catch {
    return EMPTY;
  }
  if (!isRecord(value)) {
    return EMPTY;
  }
  const checkedAt = value['checkedAt'];
  return {
    checkedAt: typeof checkedAt === 'number' && Number.isFinite(checkedAt) ? checkedAt : undefined,
    published: publishedRecord(value['published']),
    unread: unreadRecord(value['unread']),
    dismissed: textRecord(value['dismissed']),
  };
}

/** Whether `a` is a newer release than `b`; false when either is not a release version. */
export function isNewer(a: string, b: string): boolean {
  const left = parseVersion(a);
  const right = parseVersion(b);
  return left !== undefined && right !== undefined && compareVersions(left, right) > 0;
}

/** The installs a newer version is published for, leaving out those the person dismissed that version or a newer one of. */
export function noticesOf(installs: readonly TrackedInstall[], state: CheckState): readonly UpdateNotice[] {
  return installs.flatMap((install) => {
    const published = state.published[install.marketplace];
    const newest = published?.versions[install.plugin];
    if (newest === undefined || !isNewer(newest, install.version)) {
      return [];
    }
    const dismissed = state.dismissed[install.plugin];
    if (dismissed !== undefined && !isNewer(newest, dismissed)) {
      return [];
    }
    const notice: UpdateNotice = { plugin: install.plugin, marketplace: install.marketplace, installed: install.version, newest };
    const channel = published?.channels[install.plugin];
    return [channel === undefined ? notice : { ...notice, channel }];
  });
}

/** The installs whose published version the last check did not read, each with the reason; none before a first check. */
export function unreadOf(installs: readonly TrackedInstall[], state: CheckState): readonly UnreadUpdate[] {
  const { checkedAt } = state;
  if (checkedAt === undefined) {
    return [];
  }
  return installs.flatMap(({ plugin, marketplace, version }) => {
    const reason = state.unread[marketplace]?.[plugin];
    return reason === undefined ? [] : [{ plugin, marketplace, installed: version, reason, checkedAt }];
  });
}

async function installsOf({ files, paths, plugin }: UpdateLook): Promise<readonly TrackedInstall[]> {
  const text = await files.read(join(paths.pluginsFolder, plugin.listFile));
  return trackedInstallsOf((text === undefined ? undefined : plugin.installs(text)) ?? []);
}

async function stateOf({ files, paths }: UpdateLook): Promise<CheckState> {
  return parseCheckState(await files.read(join(paths.updatesFolder, STATE_FILE)));
}

/** `unreadOf` from the files alone: the host's plugin list and the kept answer, never the network. */
export async function unreadUpdates(look: UpdateLook): Promise<readonly UnreadUpdate[]> {
  return unreadOf(await installsOf(look), await stateOf(look));
}

/** A marketplace name as a folder name: anything but letters, digits, `.`, `_` and `-` becomes `_`. */
function folderName(marketplace: string): string {
  return marketplace.replace(/[^A-Za-z0-9._-]/g, '_');
}

export class UpdateCheck {
  private readonly deps: UpdateCheckDeps;

  constructor(deps: UpdateCheckDeps) {
    this.deps = deps;
  }

  /**
   * The updates to tell of now. Asks the network first when the last check is CHECK_EVERY_MS old, or dated ahead of
   * the clock (the clock set back since), and only when a tracked plugin is installed.
   */
  async notices(): Promise<readonly UpdateNotice[]> {
    const installs = await installsOf(this.deps);
    let state = await stateOf(this.deps);
    const now = this.deps.now();
    const stale = state.checkedAt === undefined || now - state.checkedAt >= CHECK_EVERY_MS || state.checkedAt > now;
    if (installs.length > 0 && stale) {
      state = await this.refresh(installs, state, now);
    }
    return noticesOf(installs, state);
  }

  /**
   * The version of `plugin` its `marketplace` publishes, asked now whatever the last check's age; what was known before
   * when it cannot be asked, and undefined when nothing was.
   */
  async newest(plugin: string, marketplace: string): Promise<string | undefined> {
    const state = await this.refresh(await installsOf(this.deps), await stateOf(this.deps), this.deps.now());
    return state.published[marketplace]?.versions[plugin];
  }

  /** Hides `plugin`'s update notices until a version newer than `version` is published. */
  async dismiss(plugin: string, version: string): Promise<void> {
    const state = await stateOf(this.deps);
    await this.save({ ...state, dismissed: { ...state.dismissed, [plugin]: version } });
  }

  private async save(state: CheckState): Promise<void> {
    await this.deps.files.write(join(this.deps.paths.updatesFolder, STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
  }

  private async refresh(installs: readonly TrackedInstall[], before: CheckState, now: number): Promise<CheckState> {
    // The claim: a tab that looks while this one asks reads a fresh check and asks nothing.
    await this.save({ ...before, checkedAt: now });
    const known = (await this.deps.files.read(join(this.deps.paths.pluginsFolder, this.deps.plugin.marketplacesFile))) ?? '';
    const published: Record<string, Published> = { ...before.published };
    // Only the marketplaces asked now change: another AI CLI's installs share the file, and keep their reasons.
    const unread = new Map(Object.entries(before.unread));
    for (const marketplace of [...new Set(installs.map((install) => install.marketplace))]) {
      const source = this.deps.plugin.marketplaceSource(known, marketplace);
      const plugins = installs.filter((install) => install.marketplace === marketplace).map((install) => install.plugin);
      const reading = source === undefined ? unreadable(plugins, 'marketplace-unknown') : await this.publishedBy(marketplace, source, plugins, before.published[marketplace]);
      if (reading.published !== undefined) {
        published[marketplace] = reading.published;
      }
      if (Object.keys(reading.unread).length > 0) {
        unread.set(marketplace, reading.unread);
      } else {
        unread.delete(marketplace);
      }
    }
    // Read again: a dismissal another tab saved while this one asked stays.
    const latest = await stateOf(this.deps);
    const after: CheckState = { checkedAt: now, published, unread: Object.fromEntries(unread), dismissed: latest.dismissed };
    await this.save(after);
    return after;
  }

  private async publishedBy(marketplace: string, source: MarketplaceSource, plugins: readonly string[], before: Published | undefined): Promise<Reading> {
    if (source.kind === 'directory') {
      return this.versionsInFolder(source.path, plugins);
    }
    const { git } = this.deps;
    const url = (await git.run(source.installLocation, ['remote', 'get-url', 'origin']))?.trim();
    if (url === undefined || url === '') {
      return unreadable(plugins, 'no-clone-address');
    }
    const repo = join(this.deps.paths.updatesFolder, `${folderName(marketplace)}.git`);
    if (!(await this.ensureRepo(repo, url))) {
      return unreadable(plugins, 'no-repository');
    }
    // The branch the clone is on: a marketplace added at a branch (a preview channel's) lists what that branch installs.
    const branch = (await git.run(source.installLocation, ['symbolic-ref', '-q', '--short', 'HEAD']))?.trim();
    const marketRef = branch !== undefined && isBranchName(branch) ? `refs/heads/${branch}` : 'HEAD';
    const listing = await git.run(repo, ['ls-remote', 'origin', marketRef, 'refs/heads/*']);
    if (listing === undefined) {
      return unreadable(plugins, 'not-asked');
    }
    const heads = refsOf(listing);
    const sha = heads.get(marketRef);
    if (sha === undefined) {
      return unreadable(plugins, 'branch-missing');
    }
    // A plugin read from another repository may have moved there while the marketplace did not: read it again.
    const unchanged = before !== undefined && before.sha === sha && Object.keys(before.remotes).length === 0 && Object.entries(before.refs).every(([ref, seen]) => heads.get(`refs/heads/${ref}`) === seen);
    if (unchanged && plugins.every((plugin) => before.versions[plugin] !== undefined)) {
      return { published: before, unread: {} };
    }
    const found = await this.versionsOnBranches({ marketplace, repo, url, marketRef, sha, heads }, plugins);
    await git.run(repo, ['gc', '--prune=now', '--quiet']);
    return found;
  }

  /** Fetches `ref` one commit deep with no file contents, and gives a reader of its files; undefined when it cannot. */
  private async fetched(repo: string, ref: string): Promise<((path: string) => Promise<string | undefined>) | undefined> {
    const { git } = this.deps;
    if ((await git.run(repo, ['fetch', '-q', '--depth', '1', '--filter=blob:none', '--no-tags', 'origin', ref])) === undefined) {
      return undefined;
    }
    return (path) => git.run(repo, ['show', `FETCH_HEAD:${path}`]);
  }

  /**
   * The versions at the marketplace's commit `sha` of `marketRef`: a plugin installed from a branch of the same
   * repository is read on that branch, one fetch per branch; one installed from another repository is read there.
   */
  private async versionsOnBranches(at: MarketplaceAt, plugins: readonly string[]): Promise<Reading> {
    const { repo, url, marketRef, sha, heads } = at;
    const read = await this.fetched(repo, marketRef);
    if (read === undefined) {
      return unreadable(plugins, 'not-asked');
    }
    const marketplace = await read(MARKETPLACE_FILE);
    if (marketplace === undefined) {
      return unreadable(plugins, 'no-marketplace-file');
    }
    const reasons: Record<string, UnreadReason> = {};
    const sources = new Map<string, PluginSource>();
    const elsewhere = new Map<string, RemoteSource>();
    for (const plugin of plugins) {
      const found = pluginSourceOf(marketplace, plugin);
      if (found === undefined) {
        reasons[plugin] = 'not-listed';
        continue;
      }
      if (found.url === undefined || sameRepository(found.url, url)) {
        sources.set(plugin, found);
      } else {
        elsewhere.set(plugin, { folder: found.folder, ref: found.ref, url: found.url });
      }
    }
    const onBranch = (ref: string | undefined): boolean => ref !== undefined && `refs/heads/${ref}` !== marketRef;
    const versions: Record<string, string> = await this.versionsAt(read, [...sources].filter(([, each]) => !onBranch(each.ref)));
    const refs: Record<string, string> = {};
    for (const ref of new Set([...sources.values()].flatMap((each) => (each.ref !== undefined && onBranch(each.ref) ? [each.ref] : [])))) {
      const onRef = [...sources].filter(([, each]) => each.ref === ref);
      const head = heads.get(`refs/heads/${ref}`);
      const readRef = head === undefined ? undefined : await this.fetched(repo, `refs/heads/${ref}`);
      if (head === undefined || readRef === undefined) {
        Object.assign(reasons, unreadAll(onRef.map(([plugin]) => plugin), head === undefined ? 'branch-missing' : 'not-asked'));
        continue;
      }
      refs[ref] = head;
      Object.assign(versions, await this.versionsAt(readRef, onRef));
    }
    // A plugin read on its own branch carries that branch's channel; one read with the marketplace, the clone's branch's.
    const marketBranch = marketRef.startsWith('refs/heads/') ? marketRef.slice('refs/heads/'.length) : undefined;
    const channels: Record<string, string> = {};
    for (const [plugin, each] of sources) {
      const channel = channelOf(onBranch(each.ref) ? each.ref : marketBranch);
      if (channel !== undefined && versions[plugin] !== undefined) {
        channels[plugin] = channel;
      }
    }
    const remotes: Record<string, string> = {};
    for (const [plugin, each] of elsewhere) {
      const found = await this.versionElsewhere(at.marketplace, plugin, each);
      if (typeof found === 'string') {
        reasons[plugin] = found;
        continue;
      }
      remotes[plugin] = found.sha;
      versions[plugin] = found.version;
      const channel = channelOf(each.ref);
      if (channel !== undefined) {
        channels[plugin] = channel;
      }
    }
    return { published: { sha, refs, versions, channels, remotes }, unread: reasonsFor(plugins, versions, reasons) };
  }

  /**
   * `plugin`'s version on the branch of another repository its entry installs (its default branch for none), read
   * through a bare repository of its own; the reason when it cannot be read.
   */
  private async versionElsewhere(marketplace: string, plugin: string, source: RemoteSource): Promise<{ readonly sha: string; readonly version: string } | UnreadReason> {
    const { git } = this.deps;
    const repo = join(this.deps.paths.updatesFolder, `${folderName(marketplace)}.${folderName(plugin)}.git`);
    if (!(await this.ensureRepo(repo, source.url))) {
      return 'no-repository';
    }
    const ref = source.ref !== undefined && isBranchName(source.ref) ? `refs/heads/${source.ref}` : 'HEAD';
    const listing = await git.run(repo, ['ls-remote', 'origin', ref]);
    if (listing === undefined) {
      return 'not-asked';
    }
    const sha = refsOf(listing).get(ref);
    if (sha === undefined) {
      return 'branch-missing';
    }
    const read = await this.fetched(repo, ref);
    if (read === undefined) {
      return 'not-asked';
    }
    const version = (await this.versionsAt(read, [[plugin, source]]))[plugin];
    await git.run(repo, ['gc', '--prune=now', '--quiet']);
    return version === undefined ? 'no-version' : { sha, version };
  }

  /** Each plugin's version read from its folder through `read`, leaving out one whose plugin.json names none. */
  private async versionsAt(read: (path: string) => Promise<string | undefined>, sources: readonly (readonly [string, PluginSource])[]): Promise<Record<string, string>> {
    const versions: Record<string, string> = {};
    for (const [plugin, { folder }] of sources) {
      const text = await read(pluginFilePath(folder));
      const version = text === undefined ? undefined : pluginVersionOf(text);
      if (version !== undefined) {
        versions[plugin] = version;
      }
    }
    return versions;
  }

  /** Makes the bare repository once, and points its `origin` at `url` with blobs fetched on demand. */
  private async ensureRepo(repo: string, url: string): Promise<boolean> {
    const { git, files } = this.deps;
    if ((await files.read(join(repo, 'HEAD'))) === undefined) {
      await files.makeFolder(repo);
      if ((await git.run(repo, ['init', '--bare', '--quiet'])) === undefined) {
        return false;
      }
    }
    for (const [key, value] of [['remote.origin.url', url], ['remote.origin.promisor', 'true'], ['remote.origin.partialclonefilter', 'blob:none']] as const) {
      if ((await git.run(repo, ['config', key, value])) === undefined) {
        return false;
      }
    }
    return true;
  }

  /** The versions a directory marketplace holds in place: a folder has no branches, so every plugin is read in it. */
  private async versionsInFolder(folder: string, plugins: readonly string[]): Promise<Reading> {
    const read = (path: string): Promise<string | undefined> => this.deps.files.read(join(folder, path));
    const marketplace = await read(MARKETPLACE_FILE);
    if (marketplace === undefined) {
      return unreadable(plugins, 'no-marketplace-file');
    }
    const sources: (readonly [string, PluginSource])[] = [];
    const reasons: Record<string, UnreadReason> = {};
    for (const plugin of plugins) {
      const found = pluginSourceOf(marketplace, plugin);
      if (found === undefined) {
        reasons[plugin] = 'not-listed';
      } else {
        sources.push([plugin, found]);
      }
    }
    const versions = await this.versionsAt(read, sources);
    return { published: { sha: '', refs: {}, versions, channels: {}, remotes: {} }, unread: reasonsFor(plugins, versions, reasons) };
  }
}

/** What one look at a marketplace gave: what it publishes, undefined when it could not be read, and each unread plugin's reason. */
interface Reading {
  readonly published: Published | undefined;
  readonly unread: UnreadPlugins;
}

/** A marketplace that could not be read at all, so none of `plugins` was. */
function unreadable(plugins: readonly string[], reason: UnreadReason): Reading {
  return { published: undefined, unread: unreadAll(plugins, reason) };
}

/** The reason of each of `plugins` with no version in `versions`: the one in `reasons`, else its plugin.json named none. */
function reasonsFor(plugins: readonly string[], versions: Readonly<Record<string, string>>, reasons: UnreadPlugins): UnreadPlugins {
  return Object.fromEntries(plugins.filter((plugin) => versions[plugin] === undefined).map((plugin) => [plugin, reasons[plugin] ?? 'no-version']));
}

/** Where a cloned marketplace was asked: its name, bare repository, address, the ref read and its commit, and its branches. */
interface MarketplaceAt {
  readonly marketplace: string;
  readonly repo: string;
  readonly url: string;
  readonly marketRef: string;
  readonly sha: string;
  readonly heads: ReadonlyMap<string, string>;
}

/** A plugin source that names another repository than its marketplace's. */
interface RemoteSource extends PluginSource {
  readonly url: string;
}

/** The refs `git ls-remote` printed, by name; none for no answer. */
function refsOf(listing: string | undefined): ReadonlyMap<string, string> {
  const refs = new Map<string, string>();
  for (const line of (listing ?? '').split('\n')) {
    const [sha, name] = line.trim().split(/\s+/);
    if (sha !== undefined && sha !== '' && name !== undefined) {
      refs.set(name, sha);
    }
  }
  return refs;
}
