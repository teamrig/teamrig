import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { TempRepo } from '../lib/temp-repo.ts';
import { type GitText, teamrigShipWritesOf } from './approval.ts';
import { releaseRefusal } from './release-pull.ts';
import { profileFor, readProfiles, type ReleasePull } from './repos.ts';
import { TEAMRIG_SHIP_VERSION_FILES } from './version-bump.ts';

const PLUGIN = 'plugins/teamrig/.claude-plugin/plugin.json';
const VERSION_TS = 'src/core/version.ts';
const RELEASE_MANIFEST = '.release-please-manifest.json';
const CHANGELOG = 'CHANGELOG.md';
const RELEASE: ReleasePull = { head: 'release-please--branches--main', changelog: CHANGELOG, queue: false };

const plugin = (version: string, more = ''): string => `{\n  "name": "teamrig",\n  "version": "${version}"${more}\n}\n`;
const versionTs = (version: string): string => `export const KIT_VERSION = '${version}';\n`;
const releaseManifest = (version: string): string => `{\n  ".": "${version}"\n}\n`;
const NOTES_BASE = '# Changelog\n\n## 0.1.0\n\n- first\n';
const notesWith = (version: string): string => NOTES_BASE.replace('# Changelog\n', `# Changelog\n\n## ${version}\n\n- a feature\n`);
const versions = (version: string): Record<string, string> => ({ [PLUGIN]: plugin(version), [VERSION_TS]: versionTs(version), [RELEASE_MANIFEST]: releaseManifest(version) });

describe('releaseRefusal rules (unit)', () => {
  const BASE = '1'.repeat(40);
  const HEAD = '2'.repeat(40);
  const ZERO = '0'.repeat(40);
  const BASE_FILES: Readonly<Record<string, string>> = { ...versions('0.1.0'), [CHANGELOG]: NOTES_BASE, 'src/a.ts': 'a\n' };

  interface Scene {
    readonly parents?: readonly string[];
    readonly changes?: readonly (readonly [string, string?, string?, string?])[];
    readonly headFiles?: Readonly<Record<string, string>>;
    readonly changelogDiff?: string;
  }

  function fakeGit(scene: Scene): GitText {
    const headFiles: Readonly<Record<string, string>> = { ...BASE_FILES, ...scene.headFiles };
    const changes = scene.changes ?? Object.keys(scene.headFiles ?? {}).sort().map((path) => [path] as const);
    const raw = changes
      .map(([path, status = 'M', oldMode = '100644', newMode = '100644']) => `:${oldMode} ${newMode} ${ZERO} ${ZERO} ${status}\0${path}\0`)
      .join('');
    const parents = scene.parents ?? [BASE];
    return (args) => {
      if (args[0] === 'merge-base') return `${BASE}\n`;
      if (args[0] === 'rev-list') return `${HEAD}${parents.length > 0 ? ` ${parents.join(' ')}` : ''}\n`;
      if (args[0] === 'diff' && args[1] === '--raw') return raw;
      if (args[0] === 'cat-file') {
        const spec = args[2] ?? '';
        const colon = spec.indexOf(':');
        const ref = spec.slice(0, colon);
        const path = spec.slice(colon + 1);
        const files = ref === BASE ? BASE_FILES : headFiles;
        const text = files[path];
        if (text === undefined) throw new Error(`missing blob ${spec}`);
        return text;
      }
      if (args[0] === 'diff' && args[1] === '-U0') {
        return scene.changelogDiff ?? '@@ -1,0 +2,4 @@\n+\n+## 0.2.0\n+\n+- a feature\n';
      }
      throw new Error(`unexpected git ${args.join(' ')}`);
    };
  }

  const check = (scene: Scene, sha = HEAD): string | null => releaseRefusal(fakeGit(scene), 'main', sha, RELEASE, TEAMRIG_SHIP_VERSION_FILES);

  it('refuses a head that also changes any other path, naming it', () => {
    assert.match(check({ headFiles: { ...versions('0.2.0'), [CHANGELOG]: notesWith('0.2.0'), 'src/a.ts': 'a, changed\n' } }) ?? '', /^src\/a\.ts is neither a version file nor the changelog CHANGELOG\.md/);
  });

  it('refuses a version file changed past its version token', () => {
    assert.equal(check({ headFiles: { ...versions('0.2.0'), [PLUGIN]: plugin('0.2.0', ',\n  "hooks": "./hooks.json"'), [CHANGELOG]: notesWith('0.2.0') } }), `${PLUGIN} changes more than its version token`);
  });

  it('refuses a version that does not rise over the merge base', () => {
    assert.equal(check({ headFiles: versions('0.0.9') }), `${RELEASE_MANIFEST} sets version 0.0.9, which does not raise 0.1.0`);
  });

  it('refuses a head that leaves a version file unraised', () => {
    assert.equal(check({ headFiles: { [PLUGIN]: plugin('0.2.0'), [VERSION_TS]: versionTs('0.2.0'), [CHANGELOG]: notesWith('0.2.0') } }), `the release pull request leaves the version of ${RELEASE_MANIFEST} as it was: a release raises every version file`);
  });

  it('refuses version files raised to different versions', () => {
    assert.equal(check({ headFiles: { ...versions('0.2.0'), [VERSION_TS]: versionTs('0.3.0') } }), 'the version files name more than one version: 0.2.0, 0.3.0');
  });

  it('refuses a changelog line deleted or rewritten', () => {
    assert.equal(
      check({ headFiles: { ...versions('0.2.0'), [CHANGELOG]: notesWith('0.2.0') }, changelogDiff: '@@ -5 +9 @@\n-- first\n+- rewritten\n' }),
      `${CHANGELOG} deletes or rewrites 1 line(s): the release pull request may only add its version's notes`,
    );
  });

  it('refuses changelog notes added in a second place (T4712)', () => {
    assert.equal(
      check({ headFiles: { ...versions('0.2.0'), [CHANGELOG]: notesWith('0.2.0') }, changelogDiff: '@@ -1,0 +2,4 @@\n+## 0.2.0\n@@ -5,0 +10 @@\n+- slipped at the end\n' }),
      `${CHANGELOG} changes 2 places: the release pull request adds its version's notes in one block`,
    );
  });

  it('refuses changelog lines added above its title (T4712)', () => {
    assert.equal(
      check({ headFiles: { ...versions('0.2.0'), [CHANGELOG]: notesWith('0.2.0') }, changelogDiff: '@@ -0,0 +1,2 @@\n+## 0.2.0\n' }),
      `${CHANGELOG} adds lines above its title: the release pull request adds its version's notes below it`,
    );
  });

  it('refuses a non-text changelog', () => {
    assert.equal(
      check({ headFiles: { ...versions('0.2.0'), [CHANGELOG]: notesWith('0.2.0') }, changelogDiff: 'Binary files a/CHANGELOG.md and b/CHANGELOG.md differ\n' }),
      `${CHANGELOG} is not text`,
    );
  });

  it('refuses a head that is main itself, as no commit of a release', () => {
    assert.equal(check({ parents: ['3'.repeat(40)] }, BASE), `the release pull request's head ${BASE} is not one commit on main: release-please writes its release as exactly one`);
  });

  it('refuses a head that changes nothing over main', () => {
    assert.equal(check({ changes: [] }), `the release pull request's head ${HEAD} changes nothing over main`);
  });
});

// Real-git specs prove every git query releaseRefusal runs (merge-base, rev-list --parents, diff --raw modes/statuses,
// cat-file blob and diff -U0); pure validation rules run on a fake git above (T5032).
describe('releaseRefusal: the release pull request merges only when it holds only a release (T4645)', () => {
  let repo: TempRepo;
  const git = (args: readonly string[]): string => repo.git(...args);
  const commitFiles = (subject: string, files: Readonly<Record<string, string>>): string => {
    const allTracked = Object.keys(files).every((path) => repo.has(path));
    for (const [path, text] of Object.entries(files)) repo.write(path, text);
    if (allTracked) {
      repo.git('commit', '-q', '-a', '-m', subject);
    } else {
      repo.git('add', '--', ...Object.keys(files));
      repo.git('commit', '-q', '-m', subject);
    }
    return repo.head();
  };
  const release = (version: string): string => commitFiles(`chore(main): release ${version}`, { ...versions(version), [CHANGELOG]: notesWith(version) });
  const refusal = (sha: string): string | null => releaseRefusal(git, 'main', sha, RELEASE, TEAMRIG_SHIP_VERSION_FILES);

  // main's base and the release branch on it, made once with git and copied per test (T5032).
  let template: TempRepo;

  before(() => {
    repo = new TempRepo('release-pull-template').init();
    repo.git('symbolic-ref', 'HEAD', 'refs/heads/main');
    commitFiles('base', { ...versions('0.1.0'), [CHANGELOG]: NOTES_BASE, 'src/a.ts': 'a\n' });
    repo.git('checkout', '-q', '-b', RELEASE.head);
    template = repo;
  });

  beforeEach(() => {
    repo = new TempRepo('release-pull').copyFrom(template);
  });

  afterEach(() => repo.remove());

  after(() => template.remove());

  it('clears a head that raises every version file to one version and adds the notes, even when main moved on', () => {
    const sha = release('0.2.0');
    assert.equal(refusal(sha), null);
    repo.git('checkout', '-q', 'main');
    commitFiles('feat: more', { 'src/a.ts': 'a2\n' });
    assert.equal(refusal(sha), null, 'reading the change from their merge base');
  });

  it('refuses a head of two commits, even when the second undoes what the first slipped in (T4712)', () => {
    commitFiles('feat: slipped in', { 'src/a.ts': 'a, changed\n' });
    const sha = commitFiles('chore(main): release 0.2.0', { ...versions('0.2.0'), [CHANGELOG]: notesWith('0.2.0'), 'src/a.ts': 'a\n' });
    assert.equal(refusal(sha), `the release pull request's head ${sha} is not one commit on main: release-please writes its release as exactly one`);
  });

  it('refuses a merge commit as the head (T4712)', () => {
    const released = release('0.2.0');
    repo.git('checkout', '-q', 'main');
    commitFiles('feat: more', { 'src/a.ts': 'a2\n' });
    repo.git('checkout', '-q', RELEASE.head);
    repo.git('merge', '-q', '--no-edit', '--no-ff', 'main');
    const sha = repo.head();
    assert.notEqual(sha, released);
    assert.equal(refusal(sha), `the release pull request's head ${sha} is not one commit on main: release-please writes its release as exactly one`);
  });

  it('refuses a changelog made executable', () => {
    const files = { ...versions('0.2.0'), [CHANGELOG]: notesWith('0.2.0') };
    for (const [path, text] of Object.entries(files)) repo.write(path, text);
    repo.git('add', '--', ...Object.keys(files));
    repo.git('update-index', '--chmod=+x', CHANGELOG);
    repo.git('commit', '-q', '-m', 'chore(main): release 0.2.0');
    assert.equal(refusal(repo.head()), `${CHANGELOG} is the changelog the release pull request may only add lines to, but its change is M 100644 to 100755`);
  });

  it('refuses a changelog the release adds, as main has one to add to (T4712)', () => {
    repo.git('checkout', '-q', 'main');
    repo.git('rm', '-q', CHANGELOG);
    repo.git('commit', '-q', '-m', 'docs: drop the notes');
    repo.git('checkout', '-q', '-B', RELEASE.head);
    const sha = commitFiles('chore(main): release 0.2.0', { ...versions('0.2.0'), [CHANGELOG]: notesWith('0.2.0') });
    assert.match(refusal(sha) ?? '', /^CHANGELOG\.md is the changelog the release pull request may only add lines to, but its change is A 000000 to 100644$/);
  });

  it('refuses a version file made executable (T4712)', () => {
    const files = { ...versions('0.2.0'), [CHANGELOG]: notesWith('0.2.0') };
    for (const [path, text] of Object.entries(files)) repo.write(path, text);
    repo.git('add', '--', ...Object.keys(files));
    repo.git('update-index', '--chmod=+x', PLUGIN);
    repo.git('commit', '-q', '-m', 'chore(main): release 0.2.0');
    assert.equal(refusal(repo.head()), `${PLUGIN} is a version file the release pull request must only edit, but its change is M 100644 to 100755`);
  });

  it('refuses a deleted version file', () => {
    repo.git('rm', '-q', RELEASE_MANIFEST);
    const sha = commitFiles('chore(main): release 0.2.0', { [PLUGIN]: plugin('0.2.0'), [VERSION_TS]: versionTs('0.2.0'), [CHANGELOG]: notesWith('0.2.0') });
    assert.equal(refusal(sha), `${RELEASE_MANIFEST} is a version file the release pull request must only edit, but its change is D 100644 to 000000`);
  });
});

describe("releaseRefusal on teamrig-pane's release, read by the shipped repos.json as ship.ts merge reads it (T4821)", () => {
  const profile = profileFor(readProfiles(), 'teamrig/teamrig-pane');
  // The pane's release raises teamrig-ui's manifest and that of the teamrig-pane copy beside it (T6601).
  const UI_PLUGIN = 'plugins/teamrig-ui/.claude-plugin/plugin.json';
  const PANE_PLUGIN = 'plugins/teamrig-pane/.claude-plugin/plugin.json';
  let repo: TempRepo;
  const commitFiles = (files: Readonly<Record<string, string>>): string => {
    const allTracked = Object.keys(files).every((path) => repo.has(path));
    for (const [path, text] of Object.entries(files)) repo.write(path, text);
    if (allTracked) {
      repo.git('commit', '-q', '-a', '-m', 'commit');
    } else {
      repo.git('add', '--', ...Object.keys(files));
      repo.git('commit', '-q', '-m', 'commit');
    }
    return repo.head();
  };
  const paneVersions = (version: string): Record<string, string> => ({ [UI_PLUGIN]: plugin(version), [PANE_PLUGIN]: plugin(version), [RELEASE_MANIFEST]: releaseManifest(version) });
  const refusal = (sha: string): string | null => {
    if (profile.release === null) throw new Error('the shipped repos.json names no teamrig-pane release');
    return releaseRefusal((args) => repo.git(...args), 'main', sha, profile.release, teamrigShipWritesOf(profile.regenerated).versionFiles);
  };

  // Made once and copied per test, as above (T5032).
  let template: TempRepo;

  before(() => {
    repo = new TempRepo('release-pull-pane-template').init();
    repo.git('symbolic-ref', 'HEAD', 'refs/heads/main');
    commitFiles({ ...paneVersions('0.76.0'), [CHANGELOG]: NOTES_BASE, 'src/a.ts': 'a\n' });
    repo.git('checkout', '-q', '-b', profile.release?.head ?? 'release');
    template = repo;
  });

  beforeEach(() => {
    repo = new TempRepo('release-pull-pane').copyFrom(template);
  });

  afterEach(() => repo.remove());

  after(() => template.remove());

  it('clears a head that raises the plugin manifest and the release manifest to one version and adds the notes', () => {
    assert.equal(refusal(commitFiles({ ...paneVersions('0.77.0'), [CHANGELOG]: notesWith('0.77.0') })), null);
  });

  it('refuses a head that leaves the release manifest unraised', () => {
    const sha = commitFiles({ [UI_PLUGIN]: plugin('0.77.0'), [PANE_PLUGIN]: plugin('0.77.0'), [CHANGELOG]: notesWith('0.77.0') });
    assert.equal(refusal(sha), `the release pull request leaves the version of ${RELEASE_MANIFEST} as it was: a release raises every version file`);
  });

  it('refuses a head that also changes code', () => {
    const sha = commitFiles({ ...paneVersions('0.77.0'), [CHANGELOG]: notesWith('0.77.0'), 'src/a.ts': 'a2\n' });
    assert.match(refusal(sha) ?? '', /^src\/a\.ts is neither a version file nor the changelog CHANGELOG\.md/);
  });
});
