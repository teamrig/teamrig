import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostPlugin } from '../ports/host/index.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { shippedPlugin } from '../testing/shipped-plugin.ts';
import { CHECK_EVERY_MS, isNewer, noticesOf, parseCheckState, unreadOf, unreadUpdates, UpdateCheck, type CheckState, type UpdateGit } from './check.ts';
import type { UnreadReason } from './unread.ts';

const PLUGINS = '/claude/plugins';
const UPDATES = '/kit/updates';
const CLONE = '/claude/plugins/marketplaces/kit';
const REPO = `${UPDATES}/kit.git`;
const START = Date.parse('2026-11-11T10:00:00Z');

function installed(versions: Readonly<Record<string, string>>): string {
  const plugins = Object.fromEntries(Object.entries(versions).map(([key, version]) => [key, [{ scope: 'user', installPath: `/cache/${version}`, version }]]));
  return JSON.stringify({ version: 2, plugins });
}

const KNOWN = JSON.stringify({
  kit: { source: { source: 'github', repo: 'owner/kit' }, installLocation: CLONE },
  local: { source: { source: 'directory', path: '/work/local' }, installLocation: '/work/local' },
});

const MARKETPLACE = JSON.stringify({ name: 'kit', plugins: [{ name: 'teamrig', source: './plugins/teamrig' }] });
const pluginJson = (version: string): string => JSON.stringify({ name: 'teamrig', version });

/** A branch of the remote other than its default one. */
interface Branch {
  readonly sha: string;
  readonly version: string;
  readonly marketplace: string;
}

/** A marketplace whose teamrig entry installs `plugins/teamrig` from branch `ref` of `url`. */
const subdirMarketplace = (ref: string, url = 'https://github.com/owner/kit.git'): string =>
  JSON.stringify({ name: 'kit', plugins: [{ name: 'teamrig', source: { source: 'git-subdir', url, path: 'plugins/teamrig', ref } }] });

/** A git that answers each call from what the remote holds now, and records every call it was asked. */
class FakeGit implements UpdateGit {
  readonly calls: string[] = [];
  sha = 'aaa111';
  version = '0.333.0';
  /** The marketplace file on the default branch; undefined for a repository without one. */
  marketplace: string | undefined = MARKETPLACE;
  online = true;
  /** Git commands that fail, whatever else holds. */
  readonly failing = new Set<string>();
  /** The branch Claude Code's clone of the marketplace is on; undefined for a detached HEAD. */
  cloneBranch: string | undefined;
  /** The remote's other branches: each one's commit, plugin version and marketplace file. */
  readonly branches = new Map<string, Branch>();
  /** Runs inside `ls-remote`, while the check is asking the network. */
  duringAsk: (() => Promise<void>) | undefined;
  /** The address of Claude Code's clone's `origin`. */
  cloneUrl = 'https://example.test/owner/kit.git';
  /** Other repositories by address: each one's branches (`HEAD` for its default one). */
  readonly others = new Map<string, Map<string, Branch>>();
  /** The address each bare repository's `origin` was pointed at. */
  private readonly urls = new Map<string, string>();
  private readonly files: MemoryFiles;
  private fetchedRef = 'HEAD';

  constructor(files: MemoryFiles) {
    this.files = files;
  }

  async run(cwd: string, args: readonly string[]): Promise<string | undefined> {
    const where = cwd.replace(/\\/g, '/');
    this.calls.push(`${where}: ${args.join(' ')}`);
    const [command] = args;
    if (command !== undefined && this.failing.has(command)) {
      return undefined;
    }
    if (command === 'remote') {
      return where === CLONE ? `${this.cloneUrl}\n` : undefined;
    }
    if (command === 'symbolic-ref') {
      return where === CLONE && this.cloneBranch !== undefined ? `${this.cloneBranch}\n` : undefined;
    }
    if (command === 'init') {
      await this.files.write(`${where}/HEAD`, 'ref: refs/heads/main\n');
      return '';
    }
    if (command === 'config' && args[1] === 'remote.origin.url' && args[2] !== undefined) {
      this.urls.set(where, args[2]);
      return '';
    }
    if (command === 'config' || command === 'gc') {
      return '';
    }
    const other = this.others.get(this.urls.get(where) ?? '');
    if (other !== undefined) {
      return this.answerElsewhere(other, args);
    }
    if (command === 'ls-remote') {
      await this.duringAsk?.();
      const heads = [...this.branches].map(([name, branch]) => `${branch.sha}\trefs/heads/${name}\n`);
      return this.online ? [`${this.sha}\tHEAD\n`, ...heads].join('') : undefined;
    }
    if (command === 'fetch') {
      this.fetchedRef = args.at(-1) ?? '';
      return this.online ? '' : undefined;
    }
    if (command === 'show') {
      const branch = this.branches.get(this.fetchedRef.replace(/^refs\/heads\//, ''));
      const path = args[1]?.replace(/^FETCH_HEAD:/, '');
      if (path === '.claude-plugin/marketplace.json') {
        return branch === undefined ? this.marketplace : branch.marketplace;
      }
      return path === 'plugins/teamrig/.claude-plugin/plugin.json' ? pluginJson(branch?.version ?? this.version) : undefined;
    }
    return undefined;
  }

  /** Another repository's answer: its branches' commits, and the plugin version on the branch last fetched. */
  private answerElsewhere(other: ReadonlyMap<string, Branch>, args: readonly string[]): string | undefined {
    const [command] = args;
    if (command === 'ls-remote') {
      return this.online ? [...other].map(([name, branch]) => `${branch.sha}\t${name === 'HEAD' ? 'HEAD' : `refs/heads/${name}`}\n`).join('') : undefined;
    }
    if (command === 'fetch') {
      this.fetchedRef = args.at(-1) ?? '';
      return this.online ? '' : undefined;
    }
    if (command === 'show' && args[1] === 'FETCH_HEAD:plugins/teamrig/.claude-plugin/plugin.json') {
      const branch = other.get(this.fetchedRef === 'HEAD' ? 'HEAD' : this.fetchedRef.replace(/^refs\/heads\//, ''));
      return branch === undefined ? undefined : pluginJson(branch.version);
    }
    return undefined;
  }

  /** The calls of one git command, for counting. */
  of(command: string): string[] {
    return this.calls.filter((call) => call.split(': ')[1]?.startsWith(command));
  }
}

function setup(versions: Readonly<Record<string, string>> = { 'teamrig@kit': '0.332.0' }, extra: Readonly<Record<string, string>> = {}, plugin: HostPlugin = shippedPlugin()) {
  const clock = new FakeClock(START);
  const files = new MemoryFiles({ [`${PLUGINS}/installed_plugins.json`]: installed(versions), [`${PLUGINS}/known_marketplaces.json`]: KNOWN, ...extra }, clock);
  const git = new FakeGit(files);
  const check = (): UpdateCheck => new UpdateCheck({ files, git, paths: { pluginsFolder: PLUGINS, updatesFolder: UPDATES }, plugin, now: () => clock.now() });
  const unread = (): CheckState['unread'] => parseCheckState(files.get(`${UPDATES}/check.json`)).unread;
  return { clock, files, git, check, plugin, unread };
}

const NOTICE = { plugin: 'teamrig', marketplace: 'kit', installed: '0.332.0', newest: '0.333.0' };

describe('UpdateCheck.newest', () => {
  it('asks the marketplace again however fresh the last check is', async () => {
    const { git, check } = setup();
    await check().notices();
    git.sha = 'bbb222';
    git.version = '0.334.0';
    assert.equal(await check().newest('teamrig', 'kit'), '0.334.0');
  });

  it('gives what was known when the marketplace cannot be asked, and nothing when nothing was', async () => {
    const known = setup();
    await known.check().notices();
    known.git.online = false;
    assert.equal(await known.check().newest('teamrig', 'kit'), '0.333.0');
    const unknown = setup();
    unknown.git.online = false;
    assert.equal(await unknown.check().newest('teamrig', 'kit'), undefined);
  });
});

describe('UpdateCheck.notices, a cloned marketplace', () => {
  it('asks the remote through its own bare repository and tells of the newer version', async () => {
    const { git, files, check } = setup();
    assert.deepEqual(await check().notices(), [NOTICE]);
    assert.deepEqual(git.calls, [
      `${CLONE}: remote get-url origin`,
      `${REPO}: init --bare --quiet`,
      `${REPO}: config remote.origin.url https://example.test/owner/kit.git`,
      `${REPO}: config remote.origin.promisor true`,
      `${REPO}: config remote.origin.partialclonefilter blob:none`,
      `${CLONE}: symbolic-ref -q --short HEAD`,
      `${REPO}: ls-remote origin HEAD refs/heads/*`,
      `${REPO}: fetch -q --depth 1 --filter=blob:none --no-tags origin HEAD`,
      `${REPO}: show FETCH_HEAD:.claude-plugin/marketplace.json`,
      `${REPO}: show FETCH_HEAD:plugins/teamrig/.claude-plugin/plugin.json`,
      `${REPO}: gc --prune=now --quiet`,
    ]);
    assert.deepEqual(parseCheckState(files.get(`${UPDATES}/check.json`)), {
      checkedAt: START,
      published: { kit: { sha: 'aaa111', refs: {}, versions: { teamrig: '0.333.0' }, channels: {}, remotes: {} } },
      unread: {},
      dismissed: {},
    });
  });

  it("reads a git-subdir entry's version on the branch it installs, not main's ahead of it (T5133)", async () => {
    const { git, files, check } = setup();
    git.marketplace = subdirMarketplace('release');
    git.version = '0.340.0';
    git.branches.set('release', { sha: 'rel111', version: '0.333.0', marketplace: subdirMarketplace('release') });
    assert.deepEqual(await check().notices(), [{ ...NOTICE, channel: 'stable' }]);
    assert.deepEqual(git.of('fetch'), [
      `${REPO}: fetch -q --depth 1 --filter=blob:none --no-tags origin HEAD`,
      `${REPO}: fetch -q --depth 1 --filter=blob:none --no-tags origin refs/heads/release`,
    ]);
    assert.deepEqual(parseCheckState(files.get(`${UPDATES}/check.json`)).published, {
      kit: { sha: 'aaa111', refs: { release: 'rel111' }, versions: { teamrig: '0.333.0' }, channels: { teamrig: 'stable' }, remotes: {} },
    });
  });

  it('tells nothing while only main is ahead of the installed release', async () => {
    const { git, check } = setup();
    git.marketplace = subdirMarketplace('release');
    git.version = '0.340.0';
    git.branches.set('release', { sha: 'rel111', version: '0.332.0', marketplace: subdirMarketplace('release') });
    assert.deepEqual(await check().notices(), []);
  });

  it('fetches again when only the installed branch moved, and nothing when no branch did', async () => {
    const { git, clock, check } = setup();
    git.marketplace = subdirMarketplace('release');
    git.branches.set('release', { sha: 'rel111', version: '0.333.0', marketplace: subdirMarketplace('release') });
    await check().notices();
    clock.advance(CHECK_EVERY_MS);
    await check().notices();
    assert.equal(git.of('fetch').length, 2, 'nothing moved: no fetch');
    git.branches.set('release', { sha: 'rel222', version: '0.334.0', marketplace: subdirMarketplace('release') });
    clock.advance(CHECK_EVERY_MS);
    assert.deepEqual(await check().notices(), [{ ...NOTICE, newest: '0.334.0', channel: 'stable' }]);
    assert.equal(git.of('fetch').length, 4);
  });

  it("reads the marketplace on the branch its clone is on, and the plugin there once (a preview channel's)", async () => {
    const { git, check } = setup();
    git.cloneBranch = 'preview';
    git.marketplace = subdirMarketplace('release');
    git.branches.set('release', { sha: 'rel111', version: '0.333.0', marketplace: subdirMarketplace('release') });
    git.branches.set('preview', { sha: 'pre111', version: '0.335.0', marketplace: subdirMarketplace('preview') });
    assert.deepEqual(await check().notices(), [{ ...NOTICE, newest: '0.335.0', channel: 'preview' }]);
    assert.ok(git.calls.includes(`${REPO}: ls-remote origin refs/heads/preview refs/heads/*`));
    assert.deepEqual(git.of('fetch'), [`${REPO}: fetch -q --depth 1 --filter=blob:none --no-tags origin refs/heads/preview`]);
  });

  it('tells nothing for a branch the remote lacks', async () => {
    const { git, check } = setup();
    git.marketplace = subdirMarketplace('release');
    assert.deepEqual(await check().notices(), []);
  });

  it("reads a plugin of a moved repository where its entry installs it from, not the clone's old name (T5374)", async () => {
    const { git, files, check } = setup();
    const moved = 'https://github.com/team/kit.git';
    const own = `${UPDATES}/kit.teamrig.git`;
    git.cloneUrl = 'git@github.com:person/kit.git';
    git.marketplace = subdirMarketplace('release', moved);
    // The clone's old name still answers (a moved repository redirects), with every branch: only the new name is read.
    git.branches.set('release', { sha: 'old111', version: '0.332.0', marketplace: subdirMarketplace('release', moved) });
    git.others.set(moved, new Map([['release', { sha: 'rel111', version: '0.333.0', marketplace: '' }]]));
    assert.deepEqual(await check().notices(), [{ ...NOTICE, channel: 'stable' }]);
    assert.ok(git.calls.includes(`${own}: config remote.origin.url ${moved}`));
    assert.deepEqual(git.of('fetch'), [
      `${REPO}: fetch -q --depth 1 --filter=blob:none --no-tags origin HEAD`,
      `${own}: fetch -q --depth 1 --filter=blob:none --no-tags origin refs/heads/release`,
    ]);
    assert.deepEqual(parseCheckState(files.get(`${UPDATES}/check.json`)).published, {
      kit: { sha: 'aaa111', refs: {}, versions: { teamrig: '0.333.0' }, channels: { teamrig: 'stable' }, remotes: { teamrig: 'rel111' } },
    });
  });

  it("reads another repository's default branch for an entry naming no branch, and nothing it lacks", async () => {
    const other = 'https://github.com/other/kit.git';
    const head = setup();
    head.git.marketplace = JSON.stringify({ name: 'kit', plugins: [{ name: 'teamrig', source: { source: 'git-subdir', url: other, path: 'plugins/teamrig' } }] });
    head.git.others.set(other, new Map([['HEAD', { sha: 'hd111', version: '0.333.0', marketplace: '' }]]));
    assert.deepEqual(await head.check().notices(), [NOTICE]);
    const lacking = setup();
    lacking.git.marketplace = subdirMarketplace('release', other);
    lacking.git.others.set(other, new Map([['preview', { sha: 'pre111', version: '0.335.0', marketplace: '' }]]));
    assert.deepEqual(await lacking.check().notices(), []);
    assert.equal(lacking.git.of('fetch').length, 1, 'no fetch of a branch the other repository lacks');
  });

  it('asks the other repository again at each check, though the marketplace did not move', async () => {
    const { git, clock, check } = setup();
    const other = 'https://github.com/other/kit.git';
    git.marketplace = subdirMarketplace('release', other);
    git.others.set(other, new Map([['release', { sha: 'rel111', version: '0.333.0', marketplace: '' }]]));
    await check().notices();
    git.others.set(other, new Map([['release', { sha: 'rel222', version: '0.334.0', marketplace: '' }]]));
    clock.advance(CHECK_EVERY_MS);
    assert.deepEqual(await check().notices(), [{ ...NOTICE, newest: '0.334.0', channel: 'stable' }]);
  });

  it('reads again a kept answer from before plugins were read on their branches', async () => {
    const { git, files, check } = setup({ 'teamrig@kit': '0.332.0' }, {
      [`${UPDATES}/check.json`]: JSON.stringify({ checkedAt: START - CHECK_EVERY_MS, published: { kit: { sha: 'aaa111', versions: { teamrig: '0.340.0' } } }, dismissed: {} }),
    });
    git.marketplace = subdirMarketplace('release');
    git.branches.set('release', { sha: 'rel111', version: '0.333.0', marketplace: subdirMarketplace('release') });
    assert.deepEqual(await check().notices(), [{ ...NOTICE, channel: 'stable' }]);
    assert.equal(parseCheckState(files.get(`${UPDATES}/check.json`)).published['kit']?.refs['release'], 'rel111');
  });

  it('tells nothing when the published version is the installed one', async () => {
    const { git, check } = setup();
    git.version = '0.332.0';
    assert.deepEqual(await check().notices(), []);
  });

  it('reads the kept answer without asking the network inside CHECK_EVERY_MS', async () => {
    const { git, clock, check } = setup();
    await check().notices();
    const asked = git.calls.length;
    clock.advance(CHECK_EVERY_MS - 1);
    assert.deepEqual(await check().notices(), [NOTICE]);
    assert.equal(git.calls.length, asked);
  });

  it('after CHECK_EVERY_MS asks for the newest commit, and fetches nothing when it is the one seen', async () => {
    const { git, clock, check } = setup();
    await check().notices();
    clock.advance(CHECK_EVERY_MS);
    assert.deepEqual(await check().notices(), [NOTICE]);
    assert.equal(git.of('ls-remote').length, 2);
    assert.equal(git.of('fetch').length, 1);
    assert.equal(git.of('init').length, 1, 'the bare repository is made once');
  });

  it('fetches again when the remote has a new commit', async () => {
    const { git, clock, check } = setup();
    await check().notices();
    git.sha = 'bbb222';
    git.version = '0.334.0';
    clock.advance(CHECK_EVERY_MS);
    assert.deepEqual(await check().notices(), [{ ...NOTICE, newest: '0.334.0' }]);
    assert.equal(git.of('fetch').length, 2);
  });

  it('keeps what was known when the remote cannot be asked, and waits CHECK_EVERY_MS before asking again', async () => {
    const { git, clock, files, check } = setup();
    await check().notices();
    git.online = false;
    clock.advance(CHECK_EVERY_MS);
    assert.deepEqual(await check().notices(), [NOTICE]);
    assert.equal(parseCheckState(files.get(`${UPDATES}/check.json`)).checkedAt, START + CHECK_EVERY_MS);
    const asked = git.calls.length;
    clock.advance(60_000);
    await check().notices();
    assert.equal(git.calls.length, asked);
  });

  it('tells nothing when the first check finds the remote offline', async () => {
    const { git, check } = setup();
    git.online = false;
    assert.deepEqual(await check().notices(), []);
    assert.equal(git.of('fetch').length, 0);
  });

  it('asks again when the kept check is dated ahead of the clock', async () => {
    const { git, clock, check } = setup();
    await check().notices();
    clock.advance(-60_000);
    await check().notices();
    assert.equal(git.of('ls-remote').length, 2);
  });

  it('claims the check before asking, so a tab that looks meanwhile asks nothing', async () => {
    const { git, check } = setup();
    let seenByOther: readonly unknown[] | undefined;
    let callsBefore = 0;
    git.duringAsk = async () => {
      git.duringAsk = undefined;
      callsBefore = git.calls.length;
      seenByOther = await check().notices();
    };
    await check().notices();
    assert.deepEqual(seenByOther, []);
    assert.equal(git.calls.length > callsBefore, true);
    assert.equal(git.of('ls-remote').length, 1);
  });

  it('keeps a dismissal another tab saved while this one asked', async () => {
    const { git, files, check } = setup();
    git.duringAsk = async () => {
      git.duringAsk = undefined;
      await check().dismiss('teamrig-pane', '0.9.0');
    };
    await check().notices();
    assert.deepEqual(parseCheckState(files.get(`${UPDATES}/check.json`)).dismissed, { 'teamrig-pane': '0.9.0' });
  });

  it('asks nothing when no tracked plugin is installed', async () => {
    const { git, check } = setup({ 'other@kit': '1.0.0' });
    assert.deepEqual(await check().notices(), []);
    assert.deepEqual(git.calls, []);
  });

  it('asks nothing for a marketplace the marketplace list does not name', async () => {
    const { git, check } = setup({ 'teamrig@gone': '0.332.0' });
    assert.deepEqual(await check().notices(), []);
    assert.deepEqual(git.calls, []);
  });

  it("reads the lists the host's plugin port names, with what it says they hold", async () => {
    const port: HostPlugin = {
      ...shippedPlugin(),
      listFile: 'plugins.txt',
      marketplacesFile: 'sources.txt',
      installs: (text) => (text === 'teamrig at 0.332.0' ? [{ key: 'teamrig@local', plugin: 'teamrig', marketplace: 'local', reach: { kind: 'every project' }, installPath: '/cache/0.332.0', version: '0.332.0', revision: '' }] : undefined),
      marketplaceSource: (text, name) => (text === 'local here' && name === 'local' ? { kind: 'directory', path: '/work/local' } : undefined),
    };
    const { git, check } = setup({}, {
      [`${PLUGINS}/plugins.txt`]: 'teamrig at 0.332.0',
      [`${PLUGINS}/sources.txt`]: 'local here',
      '/work/local/.claude-plugin/marketplace.json': MARKETPLACE,
      '/work/local/plugins/teamrig/.claude-plugin/plugin.json': pluginJson('0.340.0'),
    }, port);
    assert.deepEqual(await check().notices(), [{ plugin: 'teamrig', marketplace: 'local', installed: '0.332.0', newest: '0.340.0' }]);
    assert.deepEqual(git.calls, []);
  });
});

describe('UpdateCheck.notices, a directory marketplace', () => {
  it('reads the versions in place, with no git', async () => {
    const { git, check } = setup({ 'teamrig@local': '0.332.0' }, {
      '/work/local/.claude-plugin/marketplace.json': MARKETPLACE,
      '/work/local/plugins/teamrig/.claude-plugin/plugin.json': pluginJson('0.340.0'),
    });
    assert.deepEqual(await check().notices(), [{ plugin: 'teamrig', marketplace: 'local', installed: '0.332.0', newest: '0.340.0' }]);
    assert.deepEqual(git.calls, []);
  });

  it('tells nothing when the folder holds no marketplace file', async () => {
    const { check } = setup({ 'teamrig@local': '0.332.0' });
    assert.deepEqual(await check().notices(), []);
  });
});

describe('UpdateCheck, why a version was not read (T5376)', () => {
  const OTHER = 'https://github.com/other/kit.git';
  const cases: readonly { readonly name: string; readonly reason: UnreadReason; readonly arrange: (git: FakeGit) => void }[] = [
    { name: "the host's clone names no origin", reason: 'no-clone-address', arrange: (git) => { git.cloneUrl = ''; } },
    { name: 'the bare repository cannot be made', reason: 'no-repository', arrange: (git) => { git.failing.add('init'); } },
    { name: 'the remote gives no answer', reason: 'not-asked', arrange: (git) => { git.online = false; } },
    { name: 'the fetch of the marketplace fails', reason: 'not-asked', arrange: (git) => { git.failing.add('fetch'); } },
    { name: "the remote lacks the clone's branch", reason: 'branch-missing', arrange: (git) => { git.cloneBranch = 'gone'; } },
    { name: 'the repository holds no marketplace file', reason: 'no-marketplace-file', arrange: (git) => { git.marketplace = undefined; } },
    { name: 'the marketplace does not list the plugin', reason: 'not-listed', arrange: (git) => { git.marketplace = JSON.stringify({ name: 'kit', plugins: [] }); } },
    { name: 'the remote lacks the branch the entry installs', reason: 'branch-missing', arrange: (git) => { git.marketplace = subdirMarketplace('release'); } },
    { name: 'plugin.json names no release version', reason: 'no-version', arrange: (git) => { git.version = 'main'; } },
    {
      name: 'another repository lacks the branch the entry installs',
      reason: 'branch-missing',
      arrange: (git) => {
        git.marketplace = subdirMarketplace('release', OTHER);
        git.others.set(OTHER, new Map([['preview', { sha: 'pre111', version: '0.335.0', marketplace: '' }]]));
      },
    },
    {
      name: 'the plugin.json of another repository names no release version',
      reason: 'no-version',
      arrange: (git) => {
        git.marketplace = subdirMarketplace('release', OTHER);
        git.others.set(OTHER, new Map([['release', { sha: 'rel111', version: 'next', marketplace: '' }]]));
      },
    },
  ];
  for (const { name, reason, arrange } of cases) {
    it(`keeps ${reason} when ${name}`, async () => {
      const { git, check, unread } = setup();
      arrange(git);
      assert.deepEqual(await check().notices(), []);
      assert.deepEqual(unread(), { kit: { teamrig: reason } });
    });
  }

  it('keeps marketplace-unknown for a marketplace the marketplace list does not name', async () => {
    const { check, unread } = setup({ 'teamrig@gone': '0.332.0' });
    await check().notices();
    assert.deepEqual(unread(), { gone: { teamrig: 'marketplace-unknown' } });
  });

  it('tells a folder with no marketplace file, one not listing the plugin, and a plugin with no plugin.json apart', async () => {
    const installs = { 'teamrig@local': '0.332.0' };
    const file = '/work/local/.claude-plugin/marketplace.json';
    for (const [extra, reason] of [[{}, 'no-marketplace-file'], [{ [file]: '{"plugins":[]}' }, 'not-listed'], [{ [file]: MARKETPLACE }, 'no-version']] as const) {
      const { check, unread } = setup(installs, extra);
      await check().notices();
      assert.deepEqual(unread(), { local: { teamrig: reason } });
    }
  });

  it('keeps a reason for the one plugin not read, beside the version of the one that was', async () => {
    const { check, unread } = setup({ 'teamrig@kit': '0.332.0', 'teamrig-ui@kit': '0.90.0' });
    assert.deepEqual(await check().notices(), [NOTICE]);
    assert.deepEqual(unread(), { kit: { 'teamrig-ui': 'not-listed' } });
  });

  it('keeps the older answer beside the reason, and drops the reason once the version is read', async () => {
    const { git, clock, check, unread } = setup();
    await check().notices();
    git.online = false;
    clock.advance(CHECK_EVERY_MS);
    assert.deepEqual(await check().notices(), [NOTICE]);
    assert.deepEqual(unread(), { kit: { teamrig: 'not-asked' } });
    git.online = true;
    clock.advance(CHECK_EVERY_MS);
    await check().notices();
    assert.deepEqual(unread(), {});
  });

  it('keeps the reasons through a dismissal, a look inside CHECK_EVERY_MS and the claim of the next check', async () => {
    const { git, clock, check, unread } = setup();
    git.online = false;
    await check().notices();
    await check().dismiss('teamrig', '0.1.0');
    await check().notices();
    assert.deepEqual(unread(), { kit: { teamrig: 'not-asked' } });
    let claimed: CheckState['unread'] | undefined;
    git.duringAsk = async () => {
      claimed = unread();
    };
    clock.advance(CHECK_EVERY_MS);
    await check().notices();
    assert.deepEqual(claimed, { kit: { teamrig: 'not-asked' } });
  });

  it('keeps the reasons of a marketplace it did not ask: another AI CLI shares the file', async () => {
    const kept = { checkedAt: START - CHECK_EVERY_MS, published: {}, unread: { theirs: { teamrig: 'not-listed' } }, dismissed: {} };
    const { check, unread } = setup({ 'teamrig@kit': '0.332.0' }, { [`${UPDATES}/check.json`]: JSON.stringify(kept) });
    await check().notices();
    assert.deepEqual(unread(), { theirs: { teamrig: 'not-listed' } });
  });
});

describe('unreadOf and unreadUpdates (T5376)', () => {
  const install = { plugin: 'teamrig', marketplace: 'kit', version: '0.332.0' };
  const state: CheckState = { checkedAt: START, published: {}, unread: { kit: { teamrig: 'not-asked' }, gone: { teamrig: 'no-version' } }, dismissed: {} };

  it('gives each install with a reason, and nothing for a plugin no longer installed', () => {
    assert.deepEqual(unreadOf([install], state), [{ plugin: 'teamrig', marketplace: 'kit', installed: '0.332.0', reason: 'not-asked', checkedAt: START }]);
    assert.deepEqual(unreadOf([{ ...install, marketplace: 'other' }], state), []);
  });

  it('gives nothing before a first check', () => {
    assert.deepEqual(unreadOf([install], { ...state, checkedAt: undefined }), []);
  });

  it('reads the kept answer from the files alone, asking git nothing', async () => {
    const { git, files, check, plugin } = setup();
    git.online = false;
    await check().notices();
    const asked = git.calls.length;
    assert.deepEqual(await unreadUpdates({ files, plugin, paths: { pluginsFolder: PLUGINS, updatesFolder: UPDATES } }), [
      { plugin: 'teamrig', marketplace: 'kit', installed: '0.332.0', reason: 'not-asked', checkedAt: START },
    ]);
    assert.equal(git.calls.length, asked);
  });
});

describe('UpdateCheck.dismiss', () => {
  it('hides the dismissed version until a newer one is published', async () => {
    const { git, clock, check } = setup();
    await check().notices();
    await check().dismiss('teamrig', '0.333.0');
    assert.deepEqual(await check().notices(), []);
    git.sha = 'ccc333';
    git.version = '0.334.0';
    clock.advance(CHECK_EVERY_MS);
    assert.deepEqual(await check().notices(), [{ ...NOTICE, newest: '0.334.0' }]);
  });
});

describe('parseCheckState', () => {
  it('reads a missing file, bad JSON and another shape as nothing known', () => {
    const empty = { checkedAt: undefined, published: {}, unread: {}, dismissed: {} };
    assert.deepEqual(parseCheckState(undefined), empty);
    assert.deepEqual(parseCheckState('not json'), empty);
    assert.deepEqual(parseCheckState('[]'), empty);
  });

  it('drops fields and entries of another shape', () => {
    const text = JSON.stringify({
      checkedAt: 'soon',
      published: {
        kit: { sha: 'a', refs: { release: 'r', bad: 1 }, versions: { teamrig: '1.0.0', bad: 3 }, channels: { teamrig: 'stable', bad: 4 }, remotes: { teamrig: 'z', bad: 5 } },
        unlabelled: { sha: 'c', refs: {}, versions: { teamrig: '1.0.0' } },
        broken: { versions: {} },
        unbranched: { sha: 'b', versions: { teamrig: '1.0.0' } },
      },
      unread: { kit: { teamrig: 'not-asked', 'teamrig-ui': 'a later code' }, broken: 'not-asked' },
      dismissed: { teamrig: '1.0.0', other: false },
    });
    assert.deepEqual(parseCheckState(text), {
      checkedAt: undefined,
      published: {
        kit: { sha: 'a', refs: { release: 'r' }, versions: { teamrig: '1.0.0' }, channels: { teamrig: 'stable' }, remotes: { teamrig: 'z' } },
        unlabelled: { sha: 'c', refs: {}, versions: { teamrig: '1.0.0' }, channels: {}, remotes: {} },
      },
      unread: { kit: { teamrig: 'not-asked' }, broken: {} },
      dismissed: { teamrig: '1.0.0' },
    });
  });
});

describe('isNewer and noticesOf', () => {
  it('compares release versions, and calls anything else not newer', () => {
    assert.equal(isNewer('0.333.0', '0.332.9'), true);
    assert.equal(isNewer('0.332.0', '0.332.0'), false);
    assert.equal(isNewer('main', '0.1.0'), false);
  });

  it('leaves out an install whose marketplace published nothing for it', () => {
    const state = { checkedAt: START, published: { kit: { sha: 'a', refs: {}, versions: {}, channels: {}, remotes: {} } }, unread: {}, dismissed: {} };
    assert.deepEqual(noticesOf([{ plugin: 'teamrig', marketplace: 'kit', version: '0.1.0' }], state), []);
  });

  it('names the channel a version was read on, and none when it was read off a channel (T5133)', () => {
    const install = { plugin: 'teamrig', marketplace: 'kit', version: '0.1.0' };
    const on = { checkedAt: START, published: { kit: { sha: 'a', refs: {}, versions: { teamrig: '0.2.0' }, channels: { teamrig: 'preview' }, remotes: {} } }, unread: {}, dismissed: {} };
    assert.deepEqual(noticesOf([install], on), [{ plugin: 'teamrig', marketplace: 'kit', installed: '0.1.0', newest: '0.2.0', channel: 'preview' }]);
    const off = { ...on, published: { kit: { ...on.published.kit, channels: {} } } };
    assert.deepEqual(noticesOf([install], off), [{ plugin: 'teamrig', marketplace: 'kit', installed: '0.1.0', newest: '0.2.0' }]);
  });
});
