import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { TempRepo } from '../lib/temp-repo.ts';
import { profileFor, readProfiles } from './repos.ts';
import { shipCommits } from './ship-commits.ts';
import { realShipDeps } from './ship-deps.ts';

const ORIGIN = 'https://github.com/teamrig/teamrig.git';

/** Runs only the deps that stay inside a temp repo; sync, mainMove, proveTree, push and merge reach origin or run the checks. */
describe('realShipDeps', () => {
  let repo: TempRepo;
  let template: TempRepo;
  let base: string;

  before(() => {
    const made = new TempRepo('ship-deps-template').init();
    made.write('a.txt', 'a\n');
    made.git('add', '-A');
    made.git('commit', '-q', '-m', 'a');
    base = made.head();
    made.git('update-ref', 'refs/remotes/origin/main', base);
    made.git('remote', 'add', 'origin', ORIGIN);
    template = made;
  });

  beforeEach(() => {
    repo = new TempRepo('ship-deps').copyFrom(template);
  });
  afterEach(() => repo.remove());
  after(() => template.remove());

  it("takes the repo's profile by its origin: its merge checks", () => {
    assert.equal(realShipDeps(repo.dir, null).mergeChecks, profileFor(readProfiles(), 'teamrig/teamrig').mergeChecks);
  });

  it('refuses a repo whose origin repos.json does not list', () => {
    repo.git('remote', 'set-url', 'origin', 'https://github.com/example/unlisted.git');
    assert.throws(() => realShipDeps(repo.dir, null), /no check list for example\/unlisted/);
  });

  it('runs git, a command and node in the repo dir, and logs', () => {
    const deps = realShipDeps(repo.dir, null);
    assert.equal(deps.git(['rev-parse', 'HEAD']).trim(), base);
    deps.run('git', ['rev-parse', '--git-dir']);
    deps.node(['-e', 'process.exitCode = 0']);
    deps.log('logged');
    assert.throws(() => deps.run('git', ['rev-parse', 'refs/heads/no-such-ref']));
  });

  it('takes back nothing when no earlier run committed, and throws on a base git does not know', () => {
    const deps = realShipDeps(repo.dir, null);
    const chunks = [{ files: ['b.txt'], subject: 'core: b', body: 'why b' }];
    deps.takeBack(chunks, base);
    assert.equal(repo.git('rev-parse', 'HEAD').trim(), base);
    assert.throws(() => deps.takeBack(chunks, 'refs/heads/no-such-base'));
  });

  it("reads the build's steps from the repo's package.json", () => {
    repo.write('package.json', JSON.stringify({ scripts: { build: 'node a.ts && node b.ts --x' } }));
    assert.deepEqual(realShipDeps(repo.dir, null).buildSteps(), [['a.ts'], ['b.ts', '--x']]);
  });

  /** Creates a local bare origin beside `repo` sharing its object store and points `origin` at it without spawning git config/push. */
  const attachBareOrigin = (target: TempRepo): { readonly origin: string; readonly publishMain: (sha?: string) => void } => {
    const origin = join(target.outside, 'origin.git');
    target.git('init', '-q', '--template=', '--bare', origin);
    mkdirSync(join(origin, 'objects', 'info'), { recursive: true });
    writeFileSync(join(origin, 'objects', 'info', 'alternates'), '../../../repo/.git/objects\n');
    appendFileSync(join(target.dir, '.git', 'config'), '\n[core]\n\thooksPath = ../outside/no-hooks\n[commit]\n\tgpgsign = false\n');
    target.git('remote', 'set-url', 'origin', origin);
    const publishMain = (sha: string = target.head()): void => {
      mkdirSync(join(origin, 'refs', 'heads'), { recursive: true });
      writeFileSync(join(origin, 'refs', 'heads', 'main'), `${sha}\n`);
    };
    return { origin, publishMain };
  };

  it('syncs, sees main move and pushes the branch against origin, here a bare repo beside the temp repo', () => {
    repo.write('plugins/teamrig/.claude-plugin/plugin.json', '{ "version": "0.1.0" }\n');
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'version');
    // The profile is read from origin's URL once, when the deps are made: origin then moves to a bare repo, so the
    // fetches and the push stay on this machine. A global core.hooksPath must not run a real hook on the push.
    const deps = realShipDeps(repo.dir, null);
    const { origin, publishMain } = attachBareOrigin(repo);
    publishMain();
    repo.git('checkout', '-q', '-b', 'feat/change');

    assert.deepEqual(deps.sync(), { kind: 'current', sets: '0.1.0' });
    assert.equal(deps.mainMove(), null);
    assert.equal(deps.push(), 'feat/change');
    assert.equal(repo.git('--git-dir', origin, 'rev-parse', 'refs/heads/feat/change').trim(), repo.head());

    repo.git('commit', '-q', '--allow-empty', '-m', 'main moves');
    publishMain();
    repo.git('reset', '-q', '--hard', 'HEAD~1');
    assert.match(deps.mainMove()?.reason ?? '', /^origin\/main moved to [0-9a-f]{7}, which the branch does not contain$/);
  });

  it('a refusal after the take back and the rebase leaves the branch on the head the run started from, the tree clean (#1240)', async () => {
    repo.write('plugins/teamrig/.claude-plugin/plugin.json', '{ "version": "0.1.0" }\n');
    repo.write('src/core/version.ts', "export const KIT_VERSION = '0.1.0';\n");
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'version');
    const deps = realShipDeps(repo.dir, null);
    const { publishMain } = attachBareOrigin(repo);
    publishMain();
    repo.write('m.txt', 'm\n');
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'main moves');
    publishMain();
    repo.git('reset', '-q', '--hard', 'HEAD~1');
    repo.git('checkout', '-q', '-b', 'feat/change');
    // The earlier run's commit of the plan's first chunk, the head an approver reviewed; the second chunk has nothing
    // left to commit, so this run is refused after it took that commit back and rebased onto the moved main.
    repo.write('b.txt', 'b\n');
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'core: b');
    const start = repo.head();
    const plan = [
      { files: ['b.txt'], subject: 'core: b', body: 'why b' },
      { files: ['c.txt'], subject: 'core: c', body: 'why c' },
    ];
    const args = { repo: repo.dir, plan: 'plan.json', base: 'origin/main', merge: false, noteFile: null, approved: null };

    await assert.rejects(shipCommits(args, plan, deps), /^Error: REFUSED the plan's chunk "core: c" commits nothing/);
    assert.equal(repo.git('rev-parse', 'HEAD').trim(), start);
    assert.equal(repo.git('status', '--porcelain'), '');
  });

  it("rebases onto a main that moved and sets the plan's raise from main's version, in the repo's files", () => {
    const manifest = (version: string): string => `{ "version": "${version}" }\n`;
    const versionTs = (version: string): string => `export const KIT_VERSION = '${version}';\n`;
    const MANIFEST = 'plugins/teamrig/.claude-plugin/plugin.json';
    const VERSION_TS = 'src/core/version.ts';
    const read = (path: string): string => readFileSync(join(repo.dir, path), 'utf8');
    repo.write(MANIFEST, manifest('0.1.0'));
    repo.write(VERSION_TS, versionTs('0.1.0'));
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'version');
    // As in the spec above: the profile is read from origin's URL once, then origin moves to a bare repo here.
    const deps = realShipDeps(repo.dir, null);
    const { publishMain } = attachBareOrigin(repo);
    repo.git('checkout', '-q', '-b', 'feat/change');
    repo.write(MANIFEST, manifest('0.2.0'));
    repo.write(VERSION_TS, versionTs('0.2.0'));
    repo.git('commit', '-q', '-am', 'plugin: version 0.2.0');
    publishMain();
    repo.git('reset', '-q', '--hard', 'HEAD~1');
    repo.write(MANIFEST, manifest('0.1.1'));
    repo.write(VERSION_TS, versionTs('0.1.1'));

    assert.equal(deps.sync().sets, '0.2.1');
    // git's checkout may turn line ends to CRLF on Windows: the version is what the sync sets.
    assert.equal(read(MANIFEST).trimEnd(), manifest('0.2.1').trimEnd());
    assert.equal(read(VERSION_TS).trimEnd(), versionTs('0.2.1').trimEnd());
  });

  it("reads a head's work commits and its patch against origin's main", () => {
    repo.write('b.txt', 'b\n');
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'core: b');
    const deps = realShipDeps(repo.dir, null);
    assert.deepEqual(deps.workOf('HEAD').map((commit) => [commit.subject, commit.merge]), [['core: b', false]]);
    assert.match(deps.patchOf('HEAD', null), /^[0-9a-f]+$/);
    assert.equal(deps.patchOf('HEAD', null), deps.patchOf(repo.git('rev-parse', 'HEAD').trim(), null));
    assert.deepEqual(deps.landedOf('HEAD'), []);
  });
});
