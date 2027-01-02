import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { catchUp, ownDiff, type CatchUpDeps, type CatchUpRequest } from './catch-up.ts';
import { TEAMRIG_REGENERATION, listedPaths, regenerationFor, workPathspec } from './regenerate.ts';
import { profileFor, readProfiles } from './repos.ts';

const HEAD = 't9-change';
const SHA = 'abc1234def';
const BASE = 'base000aaa';
const TIP = 'moved00bbb';
const REBASED = 'rebased0ccc';
const REQUEST: CatchUpRequest = { head: HEAD, tip: TIP, main: 'main', regenerated: [] };

/** git in `dir` as `CatchUpDeps.gitBytes` runs it: its stdout byte for byte. */
const bytesIn = (dir: string): CatchUpDeps['gitBytes'] => (...args) => execFileSync('git', ['-C', dir, ...args]);

/** A repo with nothing regenerated writes no file and builds nothing. */
const NO_REGENERATION = {
  readText: (path: string): string => {
    throw new Error(`unexpected read of ${path}`);
  },
  writeText: (path: string): void => {
    throw new Error(`unexpected write of ${path}`);
  },
  build: (): void => {
    throw new Error('unexpected build');
  },
};

const DIFF_AT_BASE = ['diff --git a/src/a.ts b/src/a.ts', 'index 1111111..2222222 100644', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -10 +10,2 @@ export function a() {', '-old', '+new', '+more'].join('\n');
/** The same change on the moved main: other blob ids, its lines further down. */
const DIFF_ON_TIP = DIFF_AT_BASE.replace('index 1111111..2222222', 'index 3333333..4444444').replace('@@ -10 +10,2 @@', '@@ -14 +14,2 @@');

interface Fixture {
  checkedOut?: string;
  status?: string;
  rebase?: 'clean' | 'conflict';
  diffOnTip?: string;
  push?: Error;
  /** Where main is on origin when it is read again after a failed push: TIP (unmoved) unless given. */
  movedTo?: string;
}

/** git in a repo dir whose `HEAD` main moved past; every call is kept, and one it does not expect throws. */
function fakeGit(fixture: Fixture = {}): Pick<CatchUpDeps, 'git' | 'gitBytes'> & { calls: string[] } {
  const calls: string[] = [];
  const diff = (from: string, to: string): string => ['diff', '--unified=3', '--no-color', '--no-ext-diff', '--text', '--no-textconv', '--no-renames', from, to].join(' ');
  const answers: Record<string, string> = {
    [`rev-parse refs/heads/${HEAD}`]: SHA,
    'rev-parse --abbrev-ref HEAD': fixture.checkedOut ?? HEAD,
    'status --porcelain': fixture.status ?? '',
    [`merge-base ${SHA} ${TIP}`]: BASE,
    // Main holds none of the head's commits: it is stacked on no parent.
    [`cherry ${TIP} ${SHA} ${BASE}`]: `+ ${SHA}`,
    [diff(BASE, SHA)]: DIFF_AT_BASE,
    'rebase --abort': '',
    'rev-parse HEAD': REBASED,
    [diff(TIP, REBASED)]: fixture.diffOnTip ?? DIFF_ON_TIP,
    'fetch --quiet origin main': '',
    'rev-parse refs/remotes/origin/main': fixture.movedTo ?? TIP,
    // The caught-up head sits on TIP, so it contains TIP and no later tip.
    [`merge-base HEAD ${fixture.movedTo ?? TIP}`]: TIP,
  };
  const branch = fixture.checkedOut ?? HEAD;
  const git = (...args: string[]): string => {
    const key = args.join(' ');
    calls.push(key);
    if (key === `rebase --quiet ${TIP}` && fixture.rebase !== 'conflict') return '';
    if (key === `rebase --quiet ${TIP}`) throw new Error('CONFLICT (content): Merge conflict in src/a.ts');
    if (key.startsWith('push ') && fixture.push !== undefined) throw fixture.push;
    if (key === 'rev-parse --abbrev-ref HEAD') return branch;
    // Pushing or resetting the head says nothing.
    if (key.startsWith('push --quiet ') || key.startsWith('reset --quiet --hard ')) return '';
    const answer = answers[key];
    if (answer === undefined) throw new Error(`unexpected git ${key}`);
    return answer;
  };
  return { git, gitBytes: (...args) => Buffer.from(git(...args)), calls };
}

test('the same change on a newer main has the same own diff; a changed line does not', () => {
  const { gitBytes } = fakeGit();
  assert.equal(ownDiff(gitBytes, BASE, SHA), ownDiff(gitBytes, TIP, REBASED));
  const changed = fakeGit({ diffOnTip: DIFF_ON_TIP.replace('+more', '+other') });
  assert.notEqual(ownDiff(changed.gitBytes, BASE, SHA), ownDiff(changed.gitBytes, TIP, REBASED));
  const moved = fakeGit({ diffOnTip: DIFF_ON_TIP.replace('@@ -14 +14,2 @@ export function a() {', '@@ -14 +14,2 @@ export function b() {') });
  assert.notEqual(ownDiff(moved.gitBytes, BASE, SHA), ownDiff(moved.gitBytes, TIP, REBASED), 'the same lines in another function are another change');
});

test('a head main moved past rebases cleanly onto its tip in place, keeps its diff, and is pushed to the same branch with a lease on its old sha (T2809, T4907)', () => {
  const { git, gitBytes, calls } = fakeGit();
  const log: string[] = [];
  assert.deepEqual(catchUp({ ...NO_REGENERATION, git, gitBytes, log: (line) => log.push(line) }, REQUEST), { kind: 'rebased', head: HEAD, sha: REBASED });
  assert.ok(!calls.some((call) => call.startsWith('switch') || call.startsWith('branch')), 'no new branch: the same pull request');
  assert.equal(calls.at(-1), `push --quiet --force-with-lease=refs/heads/${HEAD}:${SHA} origin HEAD:refs/heads/${HEAD}`);
  assert.deepEqual(log, [`main moved to moved00, which ${HEAD} abc1234 does not contain: rebased it cleanly with the same diff and pushed it to ${HEAD} rebased; merging that`]);
});

/** The call that puts the head back as it was, after a rebase was tried. */
const RESTORED = [`reset --quiet --hard ${SHA}`];

test('a conflicting rebase is aborted and refused, with the head back on its sha', () => {
  const { git, gitBytes, calls } = fakeGit({ rebase: 'conflict' });
  const result = catchUp({ ...NO_REGENERATION, git, gitBytes, log: () => undefined }, REQUEST);
  assert.equal(result.kind, 'refused');
  assert.match(result.kind === 'refused' ? result.reason : '', /^main moved to moved00, which t9-change abc1234 does not contain, and rebasing it onto that tip conflicts: rebase it by hand/);
  assert.deepEqual(calls.slice(-2), ['rebase --abort', ...RESTORED]);
  assert.ok(!calls.some((call) => call.startsWith('push')));
});

test('a clean rebase whose diff changed is refused and never pushed', () => {
  const { git, gitBytes, calls } = fakeGit({ diffOnTip: DIFF_ON_TIP.replace('+more', '+other') });
  const result = catchUp({ ...NO_REGENERATION, git, gitBytes, log: () => undefined }, REQUEST);
  assert.match(result.kind === 'refused' ? result.reason : '', /, and its diff changes when rebased onto that tip: rebase it by hand, check it/);
  assert.deepEqual(calls.slice(-1), RESTORED);
  assert.ok(!calls.some((call) => call.startsWith('push')));
});

test('a failed push is refused with its error, the repo dir back on the head', () => {
  const { git, gitBytes, calls } = fakeGit({ push: new Error('pre-push: the local gate failed') });
  const result = catchUp({ ...NO_REGENERATION, git, gitBytes, log: () => undefined }, REQUEST);
  assert.match(result.kind === 'refused' ? result.reason : '', /, and pushing it rebased to t9-change failed: pre-push: the local gate failed$/);
  assert.ok(calls.includes(`merge-base HEAD ${TIP}`), 'main was read again and had not moved');
  assert.deepEqual(calls.slice(-1), RESTORED);
});

test('a failed push while main moved again comes back as moved, with the new tip, the repo dir back on the head (T4131)', () => {
  const AGAIN = 'again00ddd';
  const { git, gitBytes, calls } = fakeGit({ push: new Error('pre-push: the plugin version 0.2.1 is already on main'), movedTo: AGAIN });
  const log: string[] = [];
  const result = catchUp({ ...NO_REGENERATION, git, gitBytes, log: (line) => log.push(line) }, REQUEST);
  assert.equal(result.kind, 'moved');
  assert.equal(result.kind === 'moved' ? result.tip : '', AGAIN);
  assert.match(result.kind === 'moved' ? result.reason : '', /^t9-change abc1234 was caught up, and main moved again to again00 while it was pushed rebased to t9-change, and that push failed: pre-push: the plugin version 0\.2\.1 is already on main$/);
  assert.ok(calls.indexOf(`merge-base HEAD ${AGAIN}`) < calls.lastIndexOf(RESTORED[0] ?? ''), 'main is read against the caught-up head, before it is dropped');
  assert.deepEqual(calls.slice(-1), RESTORED);
  assert.match(log.at(-1) ?? '', /: catching it up again$/);
});

test('a head not checked out, or a repo dir with uncommitted changes, is refused before any rebase', () => {
  for (const [fixture, why] of [
    [{ checkedOut: 'other' }, /, and it is not checked out in the repo dir to be rebased there/],
    [{ status: ' M src/a.ts' }, /, and the repo dir has uncommitted changes/],
  ] as const) {
    const { git, gitBytes, calls } = fakeGit(fixture);
    const result = catchUp({ ...NO_REGENERATION, git, gitBytes, log: () => undefined }, REQUEST);
    assert.match(result.kind === 'refused' ? result.reason : '', why);
    assert.ok(!calls.some((call) => call.startsWith('reset') || call.startsWith('rebase')));
  }
});

test("a main edit within git's 3 context lines of the change changes its own diff; one further away does not (the security review's F1)", (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'catch-up-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]): string => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  const filler = Array.from({ length: 6 }, (_, at) => `// line ${at}`);
  const write = (lines: readonly string[]): void => writeFileSync(join(dir, 'guard.ts'), `${lines.join('\n')}\n`);
  const commit = (lines: readonly string[]): string => {
    write(lines);
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'x');
    return git('rev-parse', 'HEAD');
  };
  const BASE_LINES = ['export function check(cmd) {', '  const c = parse(cmd);', '  log(c);', '  return allow();', '}', ...filler, 'export const far = 1;'];
  git('init', '-q');
  const base = commit(BASE_LINES);
  const change = commit(BASE_LINES.flatMap((line) => (line === '  log(c);' ? [line, '  if (isForce(c)) return deny();'] : [line])));
  const own = ownDiff(bytesIn(dir), base, change);
  const onMain = (from: string, to: string): string => {
    git('checkout', '-q', base);
    const tip = commit(BASE_LINES.map((line) => (line === from ? to : line)));
    git('checkout', '-q', change);
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'rebase', '-q', tip);
    return ownDiff(bytesIn(dir), tip, git('rev-parse', 'HEAD'));
  };
  assert.notEqual(onMain('  const c = parse(cmd);', '  const c = parse(cmd).slice(1);'), own, 'the added check now tests another value');
  assert.equal(onMain('export const far = 1;', 'export const far = 2;'), own);
});

test("two different changes have different own diffs even where the repo's attributes filter the file's diff through a textconv (T3358)", (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'catch-up-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]): string => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  const commit = (content: string): string => {
    writeFileSync(join(dir, 'a.txt'), content);
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'x');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  // A textconv that prints nothing makes every version of a.txt read alike, so a diff through it shows no change.
  git('config', 'diff.same.textconv', 'true');
  writeFileSync(join(dir, '.gitattributes'), '*.txt diff=same\n');
  const base = commit('base\n');
  const allowed = commit('allow\n');
  git('checkout', '-q', base);
  const denied = commit('deny\n');
  assert.notEqual(ownDiff(bytesIn(dir), base, allowed), ownDiff(bytesIn(dir), base, denied));
});

for (const [what, one, other] of [
  ['a byte outside UTF-8', [0x63, 0xe8, 0x0a], [0x63, 0xe9, 0x0a]],
  ["blanks at the end of the diff's last line", [0x63, 0x0a], [0x63, 0x20, 0x20, 0x0a]],
  ['the content of a binary file', [0x00, 0x01], [0x00, 0x02]],
] as const) {
  test(`two changes that differ only in ${what} have different own diffs (T8325)`, (t) => {
    const { git, gitBytes, dir, commitFiles } = teamrigRepo(t);
    const base = git('rev-parse', 'HEAD');
    const commitBytes = (bytes: readonly number[]): string => {
      git('switch', '-q', '--detach', base);
      writeFileSync(join(dir, 'notes.txt'), Buffer.from(bytes));
      return commitFiles({}, 'docs: notes');
    };
    assert.notEqual(ownDiff(gitBytes, base, commitBytes(one)), ownDiff(gitBytes, base, commitBytes(other)));
  });
}

test('regenerationFor makes teamrig\'s version files and dist again only for exactly that list (T2988)', () => {
  assert.equal(regenerationFor(listedPaths(TEAMRIG_REGENERATION)), TEAMRIG_REGENERATION);
  assert.equal(regenerationFor([...listedPaths(TEAMRIG_REGENERATION)].reverse()), TEAMRIG_REGENERATION);
  assert.equal(regenerationFor(profileFor(readProfiles(), 'teamrig/teamrig').regenerated), TEAMRIG_REGENERATION, 'the shipped repos.json');
  assert.equal(regenerationFor(profileFor(readProfiles(), 'teamrig/ui').regenerated), null, 'teamrig-pane raises its plugin.json by hand');
  assert.equal(regenerationFor([]), null);
  assert.equal(regenerationFor(['plugins/teamrig/dist/', 'src/core/version.ts']), null);
});

const PLUGIN = 'plugins/teamrig/.claude-plugin/plugin.json';
const KIT = 'src/core/version.ts';
const RELEASE = '.release-please-manifest.json';
/** release-please's manifest at `version`, which main leaves at an older release than its plugin version. */
const release = (version: string): string => `{\n  ".": "${version}"\n}\n`;

/**
 * A teamrig-like repo and its bare origin: plugin.json and version.ts carry the version, and the "build" writes one
 * dist file per src file. main and the change each raise the version from the same base, with the dist rebuilt.
 */
interface TeamrigRepo {
  readonly dir: string;
  readonly git: (...args: string[]) => string;
  readonly gitBytes: CatchUpDeps['gitBytes'];
  readonly build: () => void;
  readonly commitFiles: (files: Readonly<Record<string, string>>, message: string) => string;
  readonly raise: (version: string, message: string) => string;
}

/**
 * Real-git catch-up tests start from repos built once for the file and copied per test (T5032, T5274): the git runs
 * that make them took most of each test's time on a loaded Windows host, and copying their files costs far less.
 * These are the template folders made so far, removed once the file ends.
 */
const templates: string[] = [];

after(() => {
  for (const root of templates) rmSync(root, { recursive: true, force: true });
});

/** Makes its value the first time it is asked for and hands that same one back after. */
function once<T>(make: () => T): () => T {
  let made: { readonly value: T } | undefined;
  return () => (made ??= { value: make() }).value;
}

/** A copy of the repo and origin under `from` in a new folder, with its remote and hooks folder re-pointed there. */
function copyOf(from: string, prefix: string): { readonly root: string; readonly repo: TeamrigRepo } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  cpSync(from, root, { recursive: true });
  const repo = baseRepo(root);
  // The copy's remote and hooks folder still name the template's; each copy talks only to its own origin.
  repo.git('remote', 'set-url', 'origin', join(root, 'origin.git'));
  repo.git('config', 'core.hooksPath', join(root, 'no-hooks'));
  return { root, repo };
}

/**
 * Settles both repos of a template: a commit, and a push into origin.git, otherwise start a detached `git maintenance
 * run --auto` that goes on after the git call returns and adds and removes files under objects (its maintenance.lock)
 * while the next copy walks them, which failed that copy with ENOENT (T7886). The copies keep these settings.
 */
const SETTLED: readonly (readonly [string, string])[] = [['maintenance.auto', 'false'], ['receive.autoGc', 'false']];

/** The base repo every real-git test starts from: one commit at 0.1.0 and its dist, pushed to no origin yet. */
const baseTemplate = once((): string => {
  const root = mkdtempSync(join(tmpdir(), 'catch-up-template-'));
  templates.push(root);
  const origin = join(root, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  for (const [key, value] of SETTLED) execFileSync('git', ['-C', origin, 'config', key, value]);
  mkdirSync(join(root, 'work'));
  const { git, commitFiles, build } = baseRepo(root);
  git('init', '-q', '-b', 'main');
  for (const [key, value] of [['user.name', 't'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false'], ['core.hooksPath', join(root, 'no-hooks')], ['core.autocrlf', 'false'], ...SETTLED] as const) git('config', key, value);
  git('remote', 'add', 'origin', join(root, 'origin.git'));
  commitFiles({ 'src/a.ts': 'export const a = 1;\n', [KIT]: "export const KIT_VERSION = '0.1.0';\n", [PLUGIN]: '{\n  "name": "teamrig",\n  "version": "0.1.0"\n}\n', 'README.md': '# r\n', [RELEASE]: release('0.0.5') }, 'base');
  build();
  commitFiles({}, 'build: the first dist');
  return root;
});

/** A template built on the base: a copy of it with `setUp` run once, and what `setUp` returned. */
function templateOnBase<S>(prefix: string, setUp: (repo: TeamrigRepo) => S): () => S & { readonly root: string } {
  return once(() => {
    const { root, repo } = copyOf(baseTemplate(), prefix);
    templates.push(root);
    return { ...setUp(repo), root };
  });
}

/** A test's own copy of the template at `from` (the base unless given), removed when the test ends. */
function teamrigRepo(t: { after: (fn: () => void) => void }, from: string = baseTemplate()): TeamrigRepo {
  const { root, repo } = copyOf(from, 'catch-up-regen-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return repo;
}

/** The steps on the repo at `<root>/work`, whatever is in it yet. */
function baseRepo(root: string): TeamrigRepo {
  const dir = join(root, 'work');
  const git = (...args: string[]): string => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  const write = (path: string, text: string): void => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const build = (): void => {
    for (const name of readdirSync(join(dir, 'src')).filter((file) => file.endsWith('.ts'))) write(`plugins/teamrig/dist/${name.replace(/\.ts$/, '.js')}`, `// built\n${readFileSync(join(dir, 'src', name), 'utf8')}`);
  };
  const commitFiles = (files: Readonly<Record<string, string>>, message: string): string => {
    for (const [path, text] of Object.entries(files)) write(path, text);
    git('add', '-A');
    git('commit', '-q', '-s', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const raise = (version: string, message: string): string => {
    commitFiles({ [PLUGIN]: `{\n  "name": "teamrig",\n  "version": "${version}"\n}\n`, [KIT]: `export const KIT_VERSION = '${version}';\n` }, message);
    build();
    return commitFiles({}, 'build: rebuild the plugin dist');
  };
  return { dir, git, gitBytes: bytesIn(dir), build, commitFiles, raise };
}

/** What the change and main each commit before main moves past the change. */
interface MovedPastWork {
  readonly work: Readonly<Record<string, string>>;
  readonly mainWork?: Readonly<Record<string, string>>;
}

const MOVED_PAST_WORK: MovedPastWork = { work: { 'src/a.ts': 'export const a = 2;\n' } };
const MAIN_WORK: Readonly<Record<string, string>> = { 'src/b.ts': 'export const b = 1;\n' };

/** Moves main to 0.2.0 with `mainWork` and its dist, pushed; then commits `work` from the base on HEAD at 0.1.1, pushed. */
function moveMainPast({ git, commitFiles, raise }: TeamrigRepo, { work, mainWork = MAIN_WORK }: MovedPastWork): { readonly base: string; readonly tip: string; readonly sha: string } {
  const base = git('rev-parse', 'HEAD');
  commitFiles(mainWork, 'main: its own work');
  const tip = raise('0.2.0', 'plugin: version 0.2.0, b arrives');
  git('push', '-q', 'origin', 'main');
  git('switch', '-q', '--create', HEAD, base);
  commitFiles(work, 'a: a changes (T9)');
  const sha = raise('0.1.1', 'plugin: version 0.1.1, a changes (T9)\n\nThe raise for a.');
  git('push', '-q', 'origin', HEAD);
  return { base, tip, sha };
}

/** The repo main moved past with the default work, shared by most tests that read it. */
const movedPastTemplate = templateOnBase('catch-up-moved-template-', (repo) => moveMainPast(repo, MOVED_PAST_WORK));

/**
 * main moved to 0.2.0 with its own work (a new src/b.ts unless `change` says) and dist; the change, from the base,
 * sits on HEAD (t9-change) at 0.1.1. With no `change`, the test copies the template that already holds it.
 */
function movedPast(t: { after: (fn: () => void) => void }, change?: MovedPastWork) {
  if (change === undefined) {
    const made = movedPastTemplate();
    return catchUpOf(teamrigRepo(t, made.root), made);
  }
  const repo = teamrigRepo(t);
  return catchUpOf(repo, moveMainPast(repo, change));
}

/** The command lines of the git processes one git call in `dir` started, read from git's trace2 events. */
function gitStarted(root: string, dir: string, ...args: string[]): string[] {
  const trace = join(mkdtempSync(join(root, 'trace2-')), 'events.json');
  execFileSync('git', ['-C', dir, ...args], { env: { ...process.env, GIT_TRACE2_EVENT: trace } });
  return readFileSync(trace, 'utf8').split('\n').filter((line) => line !== '').flatMap((line): string[] => {
    const event: unknown = JSON.parse(line);
    return isChildStart(event) ? [event.argv.join(' ')] : [];
  });
}

/** A trace2 event that starts a child process, with its command line. */
function isChildStart(event: unknown): event is { readonly event: 'child_start'; readonly argv: readonly string[] } {
  if (typeof event !== 'object' || event === null || !('event' in event) || event.event !== 'child_start' || !('argv' in event)) return false;
  const { argv } = event;
  return Array.isArray(argv) && argv.every((arg) => typeof arg === 'string');
}

test('a commit or a push in a template copy starts no git maintenance that would still be at work while the next copy runs (T7886)', (t) => {
  const repo = teamrigRepo(t, movedPastTemplate().root);
  const root = join(repo.dir, '..');
  const started = [...gitStarted(root, repo.dir, 'commit', '-q', '--allow-empty', '-m', 'one more'), ...gitStarted(root, repo.dir, 'push', '-q', 'origin', `HEAD:refs/heads/${HEAD}-again`)];
  assert.ok(started.some((line) => line.includes('receive-pack')), started.join('\n'));
  assert.deepEqual(started.filter((line) => line.includes('maintenance') || /\bgc\b/.test(line)), []);
});

/** The request and deps that catch up the head in `repo` onto the tip in `shas`. */
function catchUpOf<S extends { readonly tip: string }>(repo: TeamrigRepo, shas: S) {
  const request: CatchUpRequest = { head: HEAD, tip: shas.tip, main: 'main', regenerated: listedPaths(TEAMRIG_REGENERATION) };
  const log: string[] = [];
  const deps: CatchUpDeps = { git: repo.git, gitBytes: repo.gitBytes, log: (line) => log.push(line), readText: (path) => readFileSync(join(repo.dir, path), 'utf8'), writeText: (path, text) => writeFileSync(join(repo.dir, path), text), build: repo.build };
  return { ...repo, ...shas, request, deps, log };
}

test('a teamrig head main moved past drops its version and dist commits, replays its work, raises again on main\'s version and rebuilds the dist (T2988)', (t) => {
  const { git, gitBytes, dir, tip, sha, request, deps, log, base } = movedPast(t);
  const caught = catchUp(deps, request);
  assert.equal(caught.kind, 'rebased');
  const head = caught.kind === 'rebased' ? caught.head : '';
  assert.equal(head, HEAD);
  assert.equal(git('rev-parse', 'HEAD'), caught.kind === 'rebased' ? caught.sha : '');
  assert.equal(git('ls-remote', '--heads', 'origin', `refs/heads/${HEAD}`).split('\t')[0], git('rev-parse', 'HEAD'), 'pushed to the same branch, so the same pull request');
  assert.deepEqual(git('log', '--format=%s', `${tip}..HEAD`).split('\n'), ['build: rebuild the plugin dist', 'plugin: version 0.2.1, a changes (T9)', 'a: a changes (T9)']);
  assert.match(git('log', '-1', '--format=%B', 'HEAD~1'), /^plugin: version 0\.2\.1, a changes \(T9\)\n\nThe raise for a\.\n\nSigned-off-by: t <t@example\.com>$/);
  assert.match(git('log', '-1', '--format=%B', 'HEAD'), /^build: rebuild the plugin dist\n\nCompiled from the commits above by npm run build\.\n\n(.+\n)*Co-Authored-By: /);
  const trailers = git('log', '-1', '--format=%(trailers:key=Made-with,valueonly)', 'HEAD').trim();
  assert.match(trailers, /^teamrig \d+\.\d+\.\d+$/, 'the dist commit carries one made-with-teamrig trailer, in its trailer block (#1102)');
  assert.equal(readFileSync(join(dir, KIT), 'utf8'), "export const KIT_VERSION = '0.2.1';\n", 'the rest of the file as main has it');
  assert.equal(readFileSync(join(dir, PLUGIN), 'utf8'), '{\n  "name": "teamrig",\n  "version": "0.2.1"\n}\n');
  assert.equal(git('show', 'HEAD:plugins/teamrig/dist/a.js'), '// built\nexport const a = 2;', 'the dist built from the replayed source');
  assert.equal(git('show', 'HEAD:plugins/teamrig/dist/b.js'), "// built\nexport const b = 1;", 'main\'s own dist stays');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(ownDiff(gitBytes, tip, 'HEAD', workPathspec(TEAMRIG_REGENERATION)), ownDiff(gitBytes, base, sha, workPathspec(TEAMRIG_REGENERATION)), 'the approved work, unchanged');
  assert.deepEqual(log, [`main moved to ${tip.slice(0, 7)}, which ${HEAD} ${sha.slice(0, 7)} does not contain: replayed its work with the same diff, raised the version 0.1.1 again as 0.2.1, rebuilt the dist (1 file(s)), and pushed it to ${HEAD} ${git('rev-parse', 'HEAD').slice(0, 7)}; merging that`]);
});

test('a teamrig head with no raise and no dist replays its work and makes nothing again (T2988)', (t) => {
  const repo = teamrigRepo(t);
  const { git, commitFiles, raise } = repo;
  const base = git('rev-parse', 'HEAD');
  commitFiles({ 'src/b.ts': 'export const b = 1;\n' }, 'main: its own work');
  const tip = raise('0.2.0', 'plugin: version 0.2.0');
  git('switch', '-q', '--create', HEAD, base);
  const sha = commitFiles({ 'tools/x.ts': 'export const x = 1;\n' }, 'tools: x');
  git('push', '-q', 'origin', HEAD);
  const log: string[] = [];
  const caught = catchUp({ git, gitBytes: repo.gitBytes, log: (line) => log.push(line), ...NO_REGENERATION }, { head: HEAD, tip, main: 'main', regenerated: listedPaths(TEAMRIG_REGENERATION) });
  assert.equal(caught.kind, 'rebased');
  assert.deepEqual(git('log', '--format=%s', `${tip}..HEAD`).split('\n'), ['tools: x']);
  assert.match(log[0] ?? '', new RegExp(`does not contain: replayed its work with the same diff, nothing to make again, and pushed it to ${HEAD} `));
  assert.notEqual(git('rev-parse', 'HEAD'), sha);
});

test('a teamrig head caught up onto a main that tracks no dist drops its dist commit and builds none (T4355)', (t) => {
  const repo = teamrigRepo(t);
  const { git, commitFiles } = repo;
  const base = git('rev-parse', 'HEAD');
  git('rm', '-r', '-q', '--cached', 'plugins/teamrig/dist');
  const tip = commitFiles({ '.gitignore': 'plugins/teamrig/dist/\n' }, 'build: main tracks no dist');
  git('push', '-q', 'origin', 'main');
  git('switch', '-q', '--create', HEAD, base);
  commitFiles({ 'src/a.ts': 'export const a = 2;\n' }, 'a: a changes (T9)');
  repo.build();
  commitFiles({}, 'build: rebuild the plugin dist');
  git('push', '-q', 'origin', HEAD);
  const log: string[] = [];
  const builds: string[] = [];
  const deps: CatchUpDeps = {
    git,
    gitBytes: repo.gitBytes,
    log: (line) => log.push(line),
    readText: (path) => readFileSync(join(repo.dir, path), 'utf8'),
    writeText: (path, text) => writeFileSync(join(repo.dir, path), text),
    build: () => builds.push('build'),
  };
  const caught = catchUp(deps, { head: HEAD, tip, main: 'main', regenerated: listedPaths(TEAMRIG_REGENERATION) });
  assert.equal(caught.kind, 'rebased');
  assert.deepEqual(git('log', '--format=%s', `${tip}..HEAD`).split('\n'), ['a: a changes (T9)']);
  assert.deepEqual(builds, []);
  assert.equal(git('ls-files', '--', 'plugins/teamrig/dist'), '');
  assert.match(log[0] ?? '', /replayed its work with the same diff, built no dist, as the tip tracks none, and pushed it to t9-change /);
});

/** The repo dir as a refused catch-up must leave it: on the head, clean, and no new branch here or on origin. */
function assertRestored(git: (...args: string[]) => string, sha: string): void {
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), HEAD);
  assert.equal(git('rev-parse', 'HEAD'), sha);
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), '');
  assert.equal(git('branch', '--list', `${HEAD}-*`), '', 'no new branch here');
  assert.equal(git('ls-remote', '--heads', 'origin', `refs/heads/${HEAD}-*`), '', 'no new branch on origin');
  assert.equal(git('ls-remote', '--heads', 'origin', `refs/heads/${HEAD}`).split('\t')[0], sha, 'origin still holds the head as it was');
}

const reasonOf = (caught: ReturnType<typeof catchUp>): string => (caught.kind === 'refused' ? caught.reason : '');

/** main moved to 0.2.0, and the change's tools edit from the base checked out on HEAD, unpushed: what each manifestChange starts from. */
const manifestTemplate = templateOnBase('catch-up-manifest-template-', ({ git, commitFiles, raise }) => {
  const base = git('rev-parse', 'HEAD');
  commitFiles(MAIN_WORK, 'main: its own work');
  const tip = raise('0.2.0', 'plugin: version 0.2.0');
  git('push', '-q', 'origin', 'main');
  git('switch', '-q', '--create', HEAD, base);
  commitFiles({ 'tools/x.ts': 'export const x = 1;\n' }, 'tools: x');
  return { base, tip };
});

/** main moved to 0.2.0; the change, from the base at 0.1.0, carries a tools edit and then what `change` commits (T4298). */
function manifestChange(t: { after: (fn: () => void) => void }, change: (repo: TeamrigRepo) => void) {
  const { root, base, tip } = manifestTemplate();
  const repo = teamrigRepo(t, root);
  change(repo);
  repo.git('push', '-q', 'origin', HEAD);
  return catchUpOf(repo, { base, tip, sha: repo.git('rev-parse', 'HEAD') });
}

const SET_MANIFEST = (version: string): string => `fix(release): the release manifest starts from main's version, ${version} (T9)`;

test("a release manifest the change set to its plugin version is set again to the caught-up head's, in a commit of its own (T4298)", (t) => {
  const { git, gitBytes, dir, base, tip, sha, request, deps, log } = manifestChange(t, ({ commitFiles }) => commitFiles({ [RELEASE]: release('0.1.0') }, SET_MANIFEST('0.1.0')));
  assert.equal(catchUp(deps, request).kind, 'rebased');
  assert.deepEqual(git('log', '--format=%s', `${tip}..HEAD`).split('\n'), [SET_MANIFEST('0.2.0'), 'tools: x']);
  assert.equal(git('show', '--format=', '--name-only', 'HEAD'), RELEASE, 'the manifest alone');
  assert.equal(readFileSync(join(dir, RELEASE), 'utf8'), release('0.2.0'), "main's plugin version");
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(ownDiff(gitBytes, tip, 'HEAD', workPathspec(TEAMRIG_REGENERATION)), ownDiff(gitBytes, base, sha, workPathspec(TEAMRIG_REGENERATION)), 'the approved work, unchanged');
  assert.match(log[0] ?? '', /: replayed its work with the same diff, set \.release-please-manifest\.json 0\.1\.0 again as 0\.2\.0, and pushed it to t9-change /);
});

test('a release manifest set beside a raise follows the raise made again, before the dist (T4298)', (t) => {
  const { git, dir, tip, request, deps } = manifestChange(t, ({ commitFiles, raise }) => {
    commitFiles({ 'src/a.ts': 'export const a = 2;\n' }, 'a: a changes (T9)');
    raise('0.1.1', 'plugin: version 0.1.1, a changes (T9)');
    commitFiles({ [RELEASE]: release('0.1.1') }, SET_MANIFEST('0.1.1'));
  });
  assert.equal(catchUp(deps, request).kind, 'rebased');
  assert.deepEqual(git('log', '--format=%s', `${tip}..HEAD`).split('\n'), ['build: rebuild the plugin dist', SET_MANIFEST('0.2.1'), 'plugin: version 0.2.1, a changes (T9)', 'a: a changes (T9)', 'tools: x']);
  assert.equal(readFileSync(join(dir, RELEASE), 'utf8'), release('0.2.1'));
});

/**
 * plugin.json at `version`, with its version and repository lines four lines apart, so git replays a change to one on
 * a main that changed the other.
 */
const manifest = (version: string, repository: string, description = 'd'): string =>
  `{\n  "version": "${version}",\n  "name": "teamrig",\n  "description": "${description}",\n  "author": "a",\n  "license": "l",\n  "repository": "${repository}"\n}\n`;
const OLD_URL = 'https://example.com/old/teamrig';
const NEW_URL = 'https://example.com/new/teamrig';

/**
 * main, from a base whose plugin.json is `manifest`, moved to 0.2.0 with `mainDescription`; the change edits its
 * repository URL alone, then raises to 0.1.1 (T5869).
 */
function repositoryChange(t: { after: (fn: () => void) => void }, mainDescription = 'd') {
  const repo = teamrigRepo(t);
  const { git, commitFiles, build } = repo;
  const base = commitFiles({ [PLUGIN]: manifest('0.1.0', OLD_URL) }, 'plugin: describe it');
  commitFiles(MAIN_WORK, 'main: its own work');
  commitFiles({ [PLUGIN]: manifest('0.2.0', OLD_URL, mainDescription), [KIT]: "export const KIT_VERSION = '0.2.0';\n" }, 'plugin: version 0.2.0');
  build();
  const tip = commitFiles({}, 'build: rebuild the plugin dist');
  git('push', '-q', 'origin', 'main');
  git('switch', '-q', '--create', HEAD, base);
  commitFiles({ [PLUGIN]: manifest('0.1.0', NEW_URL) }, 'plugin: the repository moved (T9)');
  const sha = commitFiles({ [PLUGIN]: manifest('0.1.1', NEW_URL), [KIT]: "export const KIT_VERSION = '0.1.1';\n" }, 'plugin: version 0.1.1 (T9)');
  git('push', '-q', 'origin', HEAD);
  return catchUpOf(repo, { base, tip, sha });
}

test('a commit that edits plugin.json beyond its version is replayed as work and kept through the raise made again (T5869)', (t) => {
  const { git, dir, tip, request, deps } = repositoryChange(t);
  const caught = catchUp(deps, request);
  assert.equal(caught.kind, 'rebased', reasonOf(caught));
  assert.deepEqual(git('log', '--format=%s', `${tip}..HEAD`).split('\n'), ['plugin: version 0.2.1 (T9)', 'plugin: the repository moved (T9)']);
  assert.equal(readFileSync(join(dir, PLUGIN), 'utf8'), manifest('0.2.1', NEW_URL));
  assert.equal(git('status', '--porcelain'), '');
});

test("a plugin.json edit that replays cleanly but reads otherwise on main's tip is refused, the repo dir back on the head (T5869)", (t) => {
  const { git, request, deps, sha } = repositoryChange(t, 'main describes it');
  assert.match(reasonOf(catchUp(deps, request)), /its work in plugins\/teamrig\/\.claude-plugin\/plugin\.json reads otherwise when replayed onto that tip: rebase it by hand/);
  assertRestored(git, sha);
});

test('a work commit that conflicts with main is aborted and refused, the repo dir back on the head (T2988)', (t) => {
  const { git, request, deps, sha } = movedPast(t, { work: { 'src/a.ts': 'export const a = 2;\n' }, mainWork: { 'src/a.ts': 'export const a = 3;\n' } });
  assert.match(reasonOf(catchUp(deps, request)), /, and replaying its commit [0-9a-f]{9} onto that tip conflicts: rebase it by hand, ship it again with its plan \(ship\.ts <dir> <plan\.json> --merge\)/);
  assertRestored(git, sha);
});

// Every rule that refuses a change before any rebase runs on a fake git in regenerate.test.ts; this is the one real-git
// proof that such a refusal reaches the ship's reason and leaves the repo dir as it was (T5032).
test('a commit that mixes work with the version files is refused before any rebase (T2988)', (t) => {
  const { git, request, deps, sha } = movedPast(t, { work: { 'src/a.ts': 'export const a = 2;\n', [KIT]: "export const KIT_VERSION = '0.1.1';\n" } });
  assert.match(reasonOf(catchUp(deps, request)), /, and its commit [0-9a-f]{9} changes the version files or the dist together with its work, so they cannot be made again apart: ship it again with its plan/);
  assertRestored(git, sha);
});

test('a failed build is refused with its error, its leftovers cleaned and the repo dir back on the head (T2988)', (t) => {
  const { git, dir, request, deps, sha } = movedPast(t);
  const failing: CatchUpDeps = {
    ...deps,
    build: () => {
      writeFileSync(join(dir, 'plugins/teamrig/dist/half.js'), '// half\n');
      throw new Error('tsc: error TS2322');
    },
  };
  assert.match(reasonOf(catchUp(failing, request)), /, and making its version raise or dist again on that tip failed: tsc: error TS2322$/);
  assertRestored(git, sha);
});

test('a failed push of a caught-up head is refused, the repo dir back on the head (T2988)', (t) => {
  const { git, request, deps, sha } = movedPast(t);
  git('remote', 'set-url', '--push', 'origin', join(tmpdir(), 'no-such-origin-t2988.git'));
  const caught = catchUp(deps, request);
  assert.match(reasonOf(caught), /, and pushing it caught up to t9-change failed: /);
  git('config', '--unset', 'remote.origin.pushurl');
  assertRestored(git, sha);
});

test('another merge landing the same version while the catch-up push runs its gate is caught up again and lands with the next version (T4131)', (t) => {
  const { git, dir, request, deps, sha } = movedPast(t);
  // Another session's merge, from its own clone: its raise takes 0.2.1, the version this catch-up raises to.
  const other = join(dir, '..', 'other');
  execFileSync('git', ['clone', '-q', join(dir, '..', 'origin.git'), other]);
  const inOther = (...args: string[]): string => execFileSync('git', ['-C', other, '-c', 'user.name=o', '-c', 'user.email=o@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  let gateRuns = 0;
  const racing: CatchUpDeps = {
    ...deps,
    // The pre-push gate runs for minutes; the other merge lands meanwhile and the plugin version gate fails the push.
    git: (...args) => {
      if (args[0] === 'push' && gateRuns++ === 0) {
        writeFileSync(join(other, PLUGIN), '{\n  "name": "teamrig",\n  "version": "0.2.1"\n}\n');
        writeFileSync(join(other, KIT), "export const KIT_VERSION = '0.2.1';\n");
        inOther('commit', '-q', '-a', '-m', 'plugin: version 0.2.1, the other merge');
        inOther('push', '-q', 'origin', 'main');
        throw new Error('pre-push: the plugin version 0.2.1 is already on origin/main');
      }
      return deps.git(...args);
    },
  };
  const first = catchUp(racing, request);
  assert.equal(first.kind, 'moved');
  const landed = inOther('rev-parse', 'HEAD');
  assert.equal(first.kind === 'moved' ? first.tip : '', landed);
  assertRestored(git, sha);

  const second = catchUp(racing, { ...request, tip: first.kind === 'moved' ? first.tip : '' });
  assert.equal(second.kind, 'rebased');
  assert.equal(second.kind === 'rebased' ? second.head : '', HEAD, 'the same branch, so the same pull request');
  assert.equal(git('merge-base', 'HEAD', landed), landed, 'on the other merge');
  assert.equal(readFileSync(join(dir, PLUGIN), 'utf8'), '{\n  "name": "teamrig",\n  "version": "0.2.2"\n}\n');
  assert.equal(readFileSync(join(dir, KIT), 'utf8'), "export const KIT_VERSION = '0.2.2';\n");
  assert.equal(git('ls-remote', '--heads', 'origin', `refs/heads/${HEAD}`).split('\t')[0], git('rev-parse', 'HEAD'));
});

type Files = Readonly<Record<string, string>>;

/**
 * A head stacked on a parent branch (t8-parent, cut from the base) that rebase-merged first (T3343): main holds the
 * parent's work under new shas, at its own raise 0.2.1. The head carries the parent's commits under the old shas, its
 * raise to 0.1.1 and dist, then its own work and its raise to 0.1.2. `parentWork` is the parent's, a commit each;
 * `landedWork` what main lands of it (the same by default); `ownWork` the head's own.
 */
function stackedOnLanded(t: { after: (fn: () => void) => void }, options: { parentWork?: readonly Files[]; landedWork?: readonly Files[]; ownWork?: readonly Files[] } = {}) {
  const parentWork = options.parentWork ?? [{ 'src/a.ts': 'export const a = 2;\n' }];
  const repo = teamrigRepo(t);
  const { git, commitFiles, raise } = repo;
  const base = git('rev-parse', 'HEAD');
  commitFiles({ 'src/b.ts': 'export const b = 1;\n' }, 'main: its own work');
  raise('0.2.0', 'plugin: version 0.2.0, b arrives');
  git('switch', '-q', '--create', 't8-parent', base);
  parentWork.forEach((files, at) => commitFiles(files, `a: the parent's work ${at + 1} (T8)`));
  raise('0.1.1', 'plugin: version 0.1.1, a changes (T8)');
  git('switch', '-q', '--create', HEAD);
  (options.ownWork ?? [{ 'src/c.ts': 'export const c = 1;\n' }]).forEach((files, at) => commitFiles(files, `c: c arrives ${at + 1} (T9)`));
  const sha = raise('0.1.2', 'plugin: version 0.1.2, c arrives (T9)');
  git('push', '-q', 'origin', HEAD);
  git('switch', '-q', 'main');
  (options.landedWork ?? parentWork).forEach((files, at) => commitFiles(files, `a: the parent's work ${at + 1} (T8)`));
  const tip = raise('0.2.1', 'plugin: version 0.2.1, a changes (T8)');
  git('push', '-q', 'origin', 'main');
  git('switch', '-q', HEAD);
  const logs: string[] = [];
  const request: CatchUpRequest = { head: HEAD, tip, main: 'main', regenerated: listedPaths(TEAMRIG_REGENERATION) };
  const deps: CatchUpDeps = { git, gitBytes: repo.gitBytes, log: (line) => logs.push(line), readText: (path) => readFileSync(join(repo.dir, path), 'utf8'), writeText: (path, text) => writeFileSync(join(repo.dir, path), text), build: repo.build };
  return { ...repo, base, tip, sha, request, deps, logs };
}

test("a head stacked on a parent that merged first replays only its own work from the parent's tip, raised above main's (T3343)", (t) => {
  const { git, tip, request, deps, logs } = stackedOnLanded(t);
  assert.equal(reasonOf(catchUp(deps, request)), '');
  assert.deepEqual(git('log', '--format=%s', `${tip}..HEAD`).split('\n'), ['build: rebuild the plugin dist', 'plugin: version 0.2.2, c arrives (T9)', 'c: c arrives 1 (T9)']);
  assert.equal(git('show', 'HEAD:src/c.ts'), 'export const c = 1;');
  assert.ok(logs.some((line) => /^t9-change is stacked on a parent main holds already \([0-9a-f]{9}(?:, [0-9a-f]{9})*\): its own commits after [0-9a-f]{9} are caught up$/.test(line)), logs.join('\n'));
});

test("a stacked head in a repo that makes nothing again is rebased from the parent's tip, its own diff read from there (T3343)", (t) => {
  const { git, gitBytes, commitFiles } = teamrigRepo(t);
  const base = git('rev-parse', 'HEAD');
  commitFiles({ 'src/b.ts': 'export const b = 1;\n' }, 'main: its own work');
  git('switch', '-q', '--create', HEAD, base);
  commitFiles({ 'src/a.ts': 'export const a = 2;\n' }, "a: the parent's work (T8)");
  const sha = commitFiles({ 'src/c.ts': 'export const c = 1;\n' }, 'c: c arrives (T9)');
  git('push', '-q', 'origin', HEAD);
  git('switch', '-q', 'main');
  const tip = commitFiles({ 'src/a.ts': 'export const a = 2;\n' }, "a: the parent's work (T8)");
  git('push', '-q', 'origin', 'main');
  git('switch', '-q', HEAD);
  const deps: CatchUpDeps = { git, gitBytes, log: () => undefined, readText: () => '', writeText: () => undefined, build: () => undefined };
  const caught = catchUp(deps, { head: HEAD, tip, main: 'main', regenerated: [] });
  assert.equal(reasonOf(caught), '');
  assert.deepEqual(git('log', '--format=%s', `${tip}..HEAD`).split('\n'), ['c: c arrives (T9)']);
  assert.notEqual(git('rev-parse', 'HEAD'), sha);
});

test("a stacked head with a commit main holds after its own work is refused, untouched (T3343)", (t) => {
  const late = { 'src/d.ts': 'export const d = 1;\n' };
  const { git, request, deps, sha } = stackedOnLanded(t, { ownWork: [{ 'src/c.ts': 'export const c = 1;\n' }, late], landedWork: [{ 'src/a.ts': 'export const a = 2;\n' }, late] });
  assert.match(reasonOf(catchUp(deps, request)), /, and its commit [0-9a-f]{9} is on main already but follows the branch's own work: rebase it by hand, push it under a new name and merge that$/);
  assertRestored(git, sha);
});

test('a head stacked on a parent amended before it merged is refused at the amended commit, untouched (T3343)', (t) => {
  const { git, request, deps, sha } = stackedOnLanded(t, {
    parentWork: [{ 'src/a.ts': 'export const a = 2;\n' }, { 'src/e.ts': 'export const e = 1;\n' }],
    landedWork: [{ 'src/a.ts': 'export const a = 2;\n' }, { 'src/e.ts': 'export const e = 2;\n' }],
  });
  assert.match(reasonOf(catchUp(deps, request)), /, and replaying its commit [0-9a-f]{9} onto that tip conflicts: rebase it by hand/);
  assertRestored(git, sha);
});
