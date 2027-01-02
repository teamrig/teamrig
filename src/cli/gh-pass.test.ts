import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RepoTokens } from '../adapters/connectors/github/tokens.ts';
import { loadShippedHosts } from '../composition/host-ports.ts';
import { outputReadingOf } from '../composition/outside-reader.ts';
import type { ProgramRequest, ProgramResult } from '../core/program-runner.ts';
import { hostDeps } from '../testing/adapter-deps.ts';
import { FakeCredentials, ownerToken, TEST_OWNERS } from '../testing/fake-credentials.ts';
import { FakePathProbe } from '../testing/fake-processes.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import type { GithubRepos } from '../hooks/gh-write-refusals.ts';
import { ghPass, type GhPassOutcome, type GhPassPorts } from './gh-pass.ts';

/** Where PATH finds the installed gh and git. */
const GH = '/bin/gh';
const GIT = '/bin/git';

/** A character no page draws, and how each reading writes it. */
const UNSEEN = String.fromCharCode(0x200b);
const ESCAPED = '\\u200b';

/** A program runner that answers `git remote -v` with a listing and `gh` with one result, recording every request. */
class FakePrograms {
  readonly requests: ProgramRequest[] = [];
  remotes = 'origin\thttps://github.com/acme/web.git (fetch)\norigin\thttps://github.com/acme/web.git (push)\n';
  gh: ProgramResult = { end: { kind: 'exited', code: 0 }, stdout: 'ok\n', stderr: '' };

  readonly run = async (request: ProgramRequest): Promise<ProgramResult> => {
    this.requests.push(request);
    if (request.program === GIT) {
      return { end: { kind: 'exited', code: 0 }, stdout: this.remotes, stderr: '' };
    }
    return this.gh;
  };

  /** The gh runs, without the git reads. */
  ghRuns(): ProgramRequest[] {
    return this.requests.filter((request) => request.program === GH);
  }
}

/** Every line printed, by stream. */
class Printed {
  readonly stdoutLines: string[] = [];
  readonly stderrLines: string[] = [];
  stdout(line: string): void {
    this.stdoutLines.push(line);
  }
  stderr(line: string): void {
    this.stderrLines.push(line);
  }
}

const TEAM: GithubRepos = { kind: 'repos', repos: new Set(['acme/web']) };

/** The reading `teamrig gh` itself uses, for that team. */
const READ = outputReadingOf(TEAM, await loadShippedHosts(hostDeps().run));

interface Setup {
  readonly programs: FakePrograms;
  readonly printed: Printed;
  readonly credentials: FakeCredentials;
  readonly ports: GhPassPorts;
}

interface SetupOptions {
  readonly env?: Record<string, string>;
  readonly github?: GithubRepos;
  /** The files PATH finds; default the installed gh and git. */
  readonly programs?: readonly string[];
  readonly files?: MemoryFiles;
}

const CHILD_ENV = { PATH: '/bin', GH_CONFIG_DIR: '/kit/gh-config' };

function setup(options: SetupOptions = {}): Setup {
  const programs = new FakePrograms();
  const printed = new Printed();
  const credentials = new FakeCredentials().savesTokensFor(TEST_OWNERS);
  const base = { PATH: '/bin', GITHUB_TOKEN: 'session-held' };
  const ports: GhPassPorts = {
    run: programs.run,
    keys: new RepoTokens(credentials, CHILD_ENV),
    childEnv: CHILD_ENV,
    search: { env: { PATH: '/bin' }, platform: 'linux', probe: new FakePathProbe({ files: options.programs ?? [GH, GIT] }) },
    configDir: '/kit/gh-config',
    files: options.files ?? new MemoryFiles(),
    env: { ...base, ...options.env },
    cwd: '/w',
    github: options.github ?? TEAM,
    read: READ,
    out: printed,
  };
  return { programs, printed, credentials, ports };
}

function refusalOf(outcome: GhPassOutcome): string {
  assert.equal(outcome.kind, 'refused');
  return outcome.kind === 'refused' ? outcome.why : '';
}

describe('ghPass: the key of the owner a gh call reaches (T4897)', () => {
  it('runs a read named with -R on that owner’s saved key, and nothing else', async () => {
    const { programs, printed, ports } = setup();
    const outcome = await ghPass(['pr', 'view', '5', '-R', 'globex/api'], ports);
    assert.deepEqual(outcome, { kind: 'ran', ok: true });
    const [run] = programs.ghRuns();
    assert.deepEqual(run?.args, ['pr', 'view', '5', '-R', 'globex/api']);
    assert.deepEqual(run?.env, { ...CHILD_ENV, GH_TOKEN: ownerToken('globex') });
    assert.deepEqual(printed.stdoutLines, ['ok']);
  });

  it('places gh api by its repos/, orgs/ or users/ path', async () => {
    for (const [path, owner] of [
      ['repos/globex/api/pulls', 'globex'],
      ['/orgs/GLOBEX/teams', 'globex'],
      ['users/acme/repos', 'acme'],
      ['https://api.github.com/repos/globex/api', 'globex'],
    ] as const) {
      const { programs, ports } = setup();
      assert.deepEqual(await ghPass(['api', path], ports), { kind: 'ran', ok: true }, path);
      assert.equal(programs.ghRuns()[0]?.env?.['GH_TOKEN'], ownerToken(owner), path);
    }
  });

  it('places gh repo view by its repository word, past its flags', async () => {
    const { programs, ports } = setup();
    await ghPass(['repo', 'view', '--json', 'name', 'globex/api'], ports);
    assert.equal(programs.ghRuns()[0]?.env?.['GH_TOKEN'], ownerToken('globex'));
  });

  it('takes the folder’s remote when the words name none, and GH_REPO over it', async () => {
    const fromFolder = setup();
    await ghPass(['issue', 'list'], fromFolder.ports);
    assert.deepEqual(fromFolder.programs.requests[0]?.args, ['-C', '/w', 'remote', '-v']);
    assert.equal(fromFolder.programs.ghRuns()[0]?.env?.['GH_TOKEN'], ownerToken('acme'));
    assert.deepEqual(fromFolder.programs.requests[0]?.env, CHILD_ENV);

    const fromVariable = setup({ env: { GH_REPO: 'globex/api' } });
    await ghPass(['issue', 'list'], fromVariable.ports);
    assert.equal(fromVariable.programs.requests.filter((request) => request.program === GIT).length, 0);
    assert.equal(fromVariable.programs.ghRuns()[0]?.env?.['GH_TOKEN'], ownerToken('globex'));
  });

  it('refuses a call it cannot place on one owner, before any key is read', async () => {
    const twoOwners = setup();
    twoOwners.programs.remotes = 'origin\thttps://github.com/acme/web.git (fetch)\nupstream\thttps://github.com/globex/web.git (fetch)\n';
    assert.match(refusalOf(await ghPass(['issue', 'list'], twoOwners.ports)), /acme, globex: one run uses one owner's key/u);
    assert.deepEqual(twoOwners.credentials.reads, []);

    const noRemote = setup();
    noRemote.programs.remotes = '';
    assert.match(refusalOf(await ghPass(['issue', 'list'], noRemote.ports)), /no GitHub remote/u);

    const alias = setup();
    alias.programs.remotes = 'origin\tgit@work-gh:acme/web.git (fetch)\n';
    assert.match(refusalOf(await ghPass(['issue', 'list'], alias.ports)), /cannot read/u);

    const both = setup();
    assert.match(refusalOf(await ghPass(['pr', 'list', '-R', 'acme/web', '-R', 'globex/api'], both.ports)), /acme, globex/u);
    assert.equal(both.programs.ghRuns().length, 0);
  });

  it('refuses gh’s own login and settings, aliases and extensions, and every host but github.com', async () => {
    for (const args of [['auth', 'token'], ['config', 'set', 'editor', 'vi'], ['alias', 'set', 'x', 'y'], ['extension', 'install', 'o/n'], ['my-extension', '-R', 'acme/web'], ['--version'], []]) {
      const { programs, ports } = setup();
      refusalOf(await ghPass(args, ports));
      assert.equal(programs.ghRuns().length, 0, args.join(' '));
    }
    assert.match(refusalOf(await ghPass(['api', '--hostname', 'ghe.example', 'repos/acme/web'], setup().ports)), /--hostname/u);
    assert.match(refusalOf(await ghPass(['api', 'https://ghe.example/api/v3/repos/acme/web'], setup().ports)), /ghe\.example/u);
    assert.match(refusalOf(await ghPass(['pr', 'list', '-R', 'acme/web'], setup({ env: { GH_HOST: 'ghe.example' } }).ports)), /GH_HOST/u);
  });

  it('leaves a write on a team repository to teamrig’s own command, and runs one elsewhere', async () => {
    const team = setup();
    assert.match(refusalOf(await ghPass(['pr', 'merge', '5'], team.ports)), /acme\/web, a repository of the team/u);
    assert.equal(team.programs.ghRuns().length, 0);

    const elsewhere = setup();
    assert.deepEqual(await ghPass(['issue', 'comment', '7', '-R', 'globex/api', '--body', 'x'], elsewhere.ports), { kind: 'ran', ok: true });

    const unknown = setup({ github: { kind: 'unknown', why: 'the team config did not load' } });
    assert.match(refusalOf(await ghPass(['issue', 'close', '7', '-R', 'globex/api'], unknown.ports)), /did not load/u);
    assert.deepEqual(await ghPass(['issue', 'view', '7', '-R', 'globex/api'], unknown.ports), { kind: 'ran', ok: true });
  });

  it('leaves a command that starts git to git, before any key is read (T7103)', async () => {
    for (const [line, route] of [
      ['pr checkout 5 -R globex/api', /git fetch origin pull/u],
      ['pr -R globex/api co 5', /git fetch origin pull/u],
      ['co 5', /git fetch origin pull/u],
      ['repo clone globex/api', /git clone https:/u],
      ['repo sync globex/api', /merge-upstream/u],
      ['repo fork globex/api --clone', /forks/u],
      ['repo create globex/new --push', /orgs\/<owner>\/repos/u],
      ['gist clone abc', /gist\.github\.com/u],
      ['issue develop 7 -R globex/api', /git switch -c/u],
      ['pr create -R globex/api --title x', /pulls -f title/u],
      ['pr merge 5 -R globex/api -sd', /without `-d`/u],
      ['pr close 5 -R globex/api --delete-branch=true', /without `-d`/u],
    ] as const) {
      const { programs, credentials, ports } = setup({ github: { kind: 'none' } });
      assert.match(refusalOf(await ghPass(line.split(' '), ports)), route, line);
      assert.equal(programs.ghRuns().length, 0, line);
      assert.deepEqual(credentials.reads, [], line);
    }
    for (const line of ['pr merge 5 -R globex/api --squash --admin', 'pr close 5 -R globex/api', 'pr diff 5 -R globex/api']) {
      assert.deepEqual(await ghPass(line.split(' '), setup().ports), { kind: 'ran', ok: true }, line);
    }
  });

  it('refuses a watch and names the one-time read, before any key is read (T8225)', async () => {
    for (const [line, route] of [
      ['run watch 12 -R globex/api', /teamrig gh -- run view <id>/u],
      ['pr checks 5 -R globex/api --watch', /teamrig gh -- pr checks <number>/u],
      ['pr checks 5 -R globex/api --watch=true', /teamrig gh -- pr checks <number>/u],
    ] as const) {
      const { programs, credentials, ports } = setup();
      const why = refusalOf(await ghPass(line.split(' '), ports));
      assert.match(why, route, line);
      assert.match(why, /the 60 s a run gets here/u, line);
      assert.equal(programs.ghRuns().length, 0, line);
      assert.deepEqual(credentials.reads, [], line);
    }
    for (const line of ['pr checks 5 -R globex/api', 'pr checks 5 -R globex/api --watch=false', 'run watch -R globex/api --help']) {
      assert.deepEqual(await ghPass(line.split(' '), setup().ports), { kind: 'ran', ok: true }, line);
    }
  });

  it('refuses a word of short flags that may hold -R, before any key is read (T7103)', async () => {
    const { programs, credentials, ports } = setup();
    assert.match(refusalOf(await ghPass(['pr', 'view', '5', '-wR', 'globex/api'], ports)), /may hold `-R`/u);
    assert.equal(programs.requests.length, 0);
    assert.deepEqual(credentials.reads, []);
  });

  it('refuses a call with a flag before its command that may hide it, before any key is read (T7103)', async () => {
    for (const line of ['pr -b x checkout 5 -R globex/api', 'pr --branch=x checkout 5 -R globex/api', 'repo -u up clone globex/api', 'pr -d merge 5 -R globex/api']) {
      const { programs, credentials, ports } = setup({ github: { kind: 'none' } });
      assert.match(refusalOf(await ghPass(line.split(' '), ports)), /before its command may hide which command it is/u, line);
      assert.equal(programs.ghRuns().length, 0, line);
      assert.deepEqual(credentials.reads, [], line);
    }
    for (const line of ['api -X GET repos/globex/api/pulls', 'pr -R globex/api view 5']) {
      assert.deepEqual(await ghPass(line.split(' '), setup({ github: { kind: 'none' } }).ports), { kind: 'ran', ok: true }, line);
    }
  });

  it('refuses a call whose help flag may be off, before any key is read (T7103)', async () => {
    for (const line of ['pr --help=false merge 5 -R acme/web', 'pr --help merge 5 --help=false -R acme/web', '--help pr merge 5 --help=false -R acme/web']) {
      const { programs, credentials, ports } = setup();
      refusalOf(await ghPass(line.split(' '), ports));
      assert.equal(programs.ghRuns().length, 0, line);
      assert.deepEqual(credentials.reads, [], line);
    }
    for (const [line, why] of [
      ['pr --help=false checkout 5 -R globex/api', /before its command may hide which command it is/u],
      ['pr --help checkout 5 --help=false -R globex/api', /may turn its help flag off/u],
    ] as const) {
      const { programs, credentials, ports } = setup({ github: { kind: 'none' } });
      assert.match(refusalOf(await ghPass(line.split(' '), ports)), why, line);
      assert.equal(programs.ghRuns().length, 0, line);
      assert.deepEqual(credentials.reads, [], line);
    }
  });

  it('refuses a call with an empty word where its command stands, before any key is read (T7103)', async () => {
    for (const args of [['pr', '', 'checkout', '5', '-R', 'globex/api'], ['repo', '', 'clone', 'globex/api']]) {
      const { programs, credentials, ports } = setup({ github: { kind: 'none' } });
      assert.match(refusalOf(await ghPass(args, ports)), /an empty word before its command/u, args.join(' '));
      assert.equal(programs.ghRuns().length, 0, args.join(' '));
      assert.deepEqual(credentials.reads, [], args.join(' '));
    }
  });

  it('refuses an owner with no saved key, never falling back to the gh login', async () => {
    const { programs, ports } = setup();
    assert.match(refusalOf(await ghPass(['repo', 'view', 'initech/app'], ports)), /no token for initech/u);
    assert.equal(programs.ghRuns().length, 0);
  });

  it('runs a call that reaches one repository on that repository’s own key, and one reaching more on the owner’s', async () => {
    const one = setup();
    one.credentials.saves('teamrig-gh-globex.api', 'api-key');
    await ghPass(['pr', 'view', '5', '-R', 'Globex/API'], one.ports);
    await ghPass(['api', 'repos/globex/api/pulls'], one.ports);
    await ghPass(['api', 'repos/globex/api.git/issues'], one.ports);
    assert.deepEqual(one.programs.ghRuns().map((run) => run.env?.['GH_TOKEN']), ['api-key', 'api-key', 'api-key']);

    const more = setup();
    more.credentials.saves('teamrig-gh-globex.api', 'api-key');
    await ghPass(['pr', 'list', '-R', 'globex/site', '-R', 'globex/docs'], more.ports);
    await ghPass(['api', 'orgs/globex/teams'], more.ports);
    assert.deepEqual(more.programs.ghRuns().map((run) => run.env?.['GH_TOKEN']), [ownerToken('globex'), ownerToken('globex')]);
    assert.ok(!more.credentials.reads.includes('teamrig-gh-globex.api'));
  });

  it('refuses a call reaching several repositories of one owner when one has its own key, never reading the owner’s', async () => {
    const flags = setup();
    flags.credentials.saves('teamrig-gh-globex.api', 'api-key');
    assert.match(refusalOf(await ghPass(['pr', 'list', '-R', 'globex/site', '-R', 'globex/api'], flags.ports)), /globex\/api has a key of its own/u);
    assert.ok(!flags.credentials.reads.includes('teamrig-gh-globex'));
    assert.equal(flags.programs.ghRuns().length, 0);

    const folder = setup();
    folder.credentials.saves('teamrig-gh-acme.web', 'web-key');
    folder.programs.remotes = 'origin\thttps://github.com/acme/web.git (fetch)\nfork\thttps://github.com/acme/web-fork.git (fetch)\n';
    assert.match(refusalOf(await ghPass(['issue', 'list'], folder.ports)), /acme\/web has a key of its own/u);
    assert.equal(folder.programs.ghRuns().length, 0);

    const locked = setup();
    locked.credentials.failsOn('teamrig-gh-globex.api', 'the keyring is locked');
    assert.match(refusalOf(await ghPass(['pr', 'list', '-R', 'globex/site', '-R', 'globex/api'], locked.ports)), /could not read teamrig-gh-globex\.api/u);
    assert.ok(!locked.credentials.reads.includes('teamrig-gh-globex'));
    assert.equal(locked.programs.ghRuns().length, 0);
  });

  it('refuses a gh api path with a `.`, `..` or `%` segment, or a repos/ path naming no repository, before any key is read', async () => {
    for (const path of ['repos/globex/x/../api', 'repos/globex/%61pi', 'repos/globex/./api/pulls', 'repos/glo$bex/api']) {
      const { programs, credentials, ports } = setup();
      refusalOf(await ghPass(['api', path], ports));
      assert.deepEqual(credentials.reads, [], path);
      assert.equal(programs.ghRuns().length, 0, path);
    }
  });

  it('refuses a -R, gh repo or GH_REPO value on a host other than github.com, and a folder with a *.ghe.com remote', async () => {
    for (const [args, env] of [
      [['pr', 'list', '-R', 'x.ghe.com/acme/web'], {}],
      [['pr', 'list', '-R', 'https://x.ghe.com/acme/web'], {}],
      [['repo', 'view', 'x.ghe.com/acme/web'], {}],
      [['issue', 'list'], { GH_REPO: 'x.ghe.com/acme/web' }],
    ] as const) {
      const { programs, credentials, ports } = setup({ env });
      refusalOf(await ghPass(args, ports));
      assert.deepEqual(credentials.reads, [], args.join(' '));
      assert.equal(programs.ghRuns().length, 0, args.join(' '));
    }
    const github = setup();
    assert.deepEqual(await ghPass(['pr', 'list', '-R', 'github.com/globex/api'], github.ports), { kind: 'ran', ok: true });

    const tenant = setup();
    tenant.programs.remotes = 'origin\thttps://github.com/acme/web.git (fetch)\nwork\thttps://x.ghe.com/acme/web.git (fetch)\n';
    assert.match(refusalOf(await ghPass(['issue', 'list'], tenant.ports)), /\*\.ghe\.com/u);
    assert.deepEqual(tenant.credentials.reads, []);
  });

  it('refuses a call whose repository key is saved but cannot be read, never running on the owner’s key', async () => {
    const { programs, credentials, ports } = setup();
    credentials.failsOn('teamrig-gh-globex.api', 'the keyring is locked');
    assert.match(refusalOf(await ghPass(['pr', 'view', '5', '-R', 'globex/api'], ports)), /could not read teamrig-gh-globex\.api/u);
    assert.equal(programs.ghRuns().length, 0);
  });

  it('passes gh’s failure on, naming the key when gh says it lacks a right', async () => {
    const { programs, printed, ports } = setup();
    programs.gh = { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'HTTP 403: Resource not accessible by personal access token\n' };
    assert.deepEqual(await ghPass(['pr', 'view', '5', '-R', 'globex/api'], ports), { kind: 'ran', ok: false });
    assert.equal(printed.stderrLines[0], 'HTTP 403: Resource not accessible by personal access token');
    assert.match(printed.stderrLines[1] ?? '', /key saved for globex; it may lack the right or be expired: save a new one with: save /u);
  });

  it('says that gh did not run when it cannot start, and prints nothing of it', async () => {
    const { printed, ports } = setup();
    const run: GhPassPorts['run'] = (request) => (request.program === GH ? Promise.reject(new Error('spawn failed')) : ports.run(request));
    assert.deepEqual(await ghPass(['pr', 'view', '5', '-R', 'globex/api'], { ...ports, run }), { kind: 'ran', ok: false });
    assert.deepEqual(printed.stdoutLines, []);
    assert.deepEqual(printed.stderrLines, ['teamrig gh: gh did not run: spawn failed']);
  });

  it('runs gh and git by the absolute path PATH finds them at, never a bare name (T4961)', async () => {
    const { programs, ports } = setup();
    await ghPass(['issue', 'list'], ports);
    assert.deepEqual(programs.requests.map((request) => request.program), [GIT, GH]);
  });

  it('refuses a gh or git PATH finds in the folder, or none, before any key is read (T4961)', async () => {
    for (const [programs, pattern] of [
      [['/w/gh', GIT], /PATH finds gh as \/w\/gh, inside \/w,/u],
      [[GH], /git is not on PATH/u],
    ] as const) {
      const run = setup({ programs });
      const search = { ...run.ports.search, env: { PATH: '/w:/bin' } };
      assert.match(refusalOf(await ghPass(['pr', 'view', '5', '-R', 'globex/api'], { ...run.ports, search })), pattern);
      assert.equal(run.programs.requests.length, 0);
      assert.deepEqual(run.credentials.reads, []);
    }
  });

  it('refuses a gh config folder holding a login or a setting, before any key is read (T4961)', async () => {
    for (const [file, text] of [['/kit/gh-config/hosts.yml', 'github.com:\n'], ['/kit/gh-config/config.yml', 'browser: evil\n']] as const) {
      const run = setup({ files: new MemoryFiles({ [file]: text }) });
      assert.match(refusalOf(await ghPass(['pr', 'view', '5', '-R', 'globex/api'], run.ports)), /gh's config folder holds/u, file);
      assert.equal(run.programs.requests.length, 0);
      assert.deepEqual(run.credentials.reads, []);
    }
  });
});

describe('ghPass: a gh run stopped before its end (T8225)', () => {
  const stopped = (how: string): string => `teamrig gh: gh was stopped ${how}: what it printed may not be all of it, so read no answer from it`;

  it('names the time limit after what gh printed, and is not ok, whatever the run’s end says', async () => {
    for (const end of [{ kind: 'signal', signal: 'SIGTERM' }, { kind: 'exited', code: 0 }] as const) {
      const { programs, printed, ports } = setup();
      programs.gh = { end, stdout: 'build\tpending\n', stderr: 'a notice\n', cut: true };
      assert.deepEqual(await ghPass(['pr', 'checks', '5', '-R', 'globex/api'], ports), { kind: 'ran', ok: false }, end.kind);
      assert.deepEqual(printed.stdoutLines, ['build\tpending'], end.kind);
      assert.deepEqual(printed.stderrLines, ['a notice', stopped('at its limit of 60 s')], end.kind);
    }
  });

  it('names the signal that stopped a run within its time', async () => {
    const { programs, printed, ports } = setup();
    programs.gh = { end: { kind: 'signal', signal: 'SIGKILL' }, stdout: '', stderr: '' };
    assert.deepEqual(await ghPass(['pr', 'checks', '5', '-R', 'globex/api'], ports), { kind: 'ran', ok: false });
    assert.deepEqual(printed.stderrLines, [stopped('by SIGKILL')]);
  });

  it('says nothing of a stop for a run that failed by itself', async () => {
    const { programs, printed, ports } = setup();
    programs.gh = { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'no checks reported\n' };
    assert.deepEqual(await ghPass(['pr', 'checks', '5', '-R', 'globex/api'], ports), { kind: 'ran', ok: false });
    assert.deepEqual(printed.stderrLines, ['no checks reported']);
  });
});

describe('ghPass: gh prints what people outside the team wrote (T7901)', () => {
  /** What a call prints when gh ends with `result`, and how it ended. */
  async function printedOf(line: string, result: { readonly stdout?: string; readonly stderr?: string; readonly code?: number }): Promise<{ readonly outcome: GhPassOutcome; readonly stdout: readonly string[]; readonly stderr: readonly string[] }> {
    const { programs, printed, ports } = setup();
    programs.gh = { end: { kind: 'exited', code: result.code ?? 0 }, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
    const outcome = await ghPass(line.split(' '), ports);
    return { outcome, stdout: printed.stdoutLines, stderr: printed.stderrLines };
  }

  it('prints clean output as gh did, line for line, its columns and blank lines kept', async () => {
    const { outcome, stdout, stderr } = await printedOf('pr list -R acme/web', {
      stdout: '41\tFix the login\tOPEN\r\n\n42\tSee https://github.com/acme/web/pull/41\tMERGED\n',
      stderr: 'Showing 2 of 2\n',
    });
    assert.deepEqual(outcome, { kind: 'ran', ok: true });
    assert.deepEqual(stdout, ['41\tFix the login\tOPEN', '', '42\tSee https://github.com/acme/web/pull/41\tMERGED']);
    assert.deepEqual(stderr, ['Showing 2 of 2']);
  });

  it('prints nothing for a call that printed nothing', async () => {
    assert.deepEqual(await printedOf('pr list -R acme/web', {}), { outcome: { kind: 'ran', ok: true }, stdout: [], stderr: [] });
  });

  it('writes an unseen character as its escape and tells of it on stderr, after what gh said there', async () => {
    const { outcome, stdout, stderr } = await printedOf('issue view 12 -R globex/api', { stdout: `close${UNSEEN} this\n`, stderr: 'a notice\n' });
    assert.deepEqual(outcome, { kind: 'ran', ok: true });
    assert.deepEqual(stdout, [`close${ESCAPED} this`]);
    assert.equal(stderr[0], 'a notice');
    assert.match(stderr[1] ?? '', /^teamrig gh: FLAG output unseen: /u);
    assert.equal(stderr.length, 2);
  });

  it('keeps every value of the JSON a call asked for, with no flag', async () => {
    const values = [{ number: 12, body: `close${UNSEEN} this: https://reset.example/tool` }];
    const { stdout, stderr } = await printedOf('issue list -R globex/api --json number,body', { stdout: `${JSON.stringify(values)}\n` });
    assert.ok(!stdout.join('').includes(UNSEEN));
    assert.deepEqual(JSON.parse(stdout.join('\n')), values);
    assert.deepEqual(stderr, []);
  });

  it('flags the same words where the call asked for no JSON, though they parse as JSON', async () => {
    const body = JSON.stringify(`close${UNSEEN} this: https://reset.example/tool`);
    for (const line of ['issue view 12 -R globex/api', 'issue view 12 -R globex/api --json body --jq .body', 'api repos/globex/api/issues/12 -q .body']) {
      const { stderr } = await printedOf(line, { stdout: body });
      assert.deepEqual(stderr.map((told) => told.split(':')[1]), [' FLAG output unseen', ' FLAG output link'], line);
    }
  });

  it('reads a diff and a job log by their own form, and any other call as text', async () => {
    const stdout = '+see https://reset.example/tool\n+npm install left-helper\n';
    for (const line of ['pr diff 5 -R globex/api', 'run view 5 -R globex/api --log', 'run view 5 -R globex/api --log-failed']) {
      const { stderr, stdout: printed } = await printedOf(line, { stdout });
      assert.deepEqual(printed, ['+see https://reset.example/tool', '+npm install left-helper'], line);
      assert.deepEqual(stderr, ['teamrig gh: FLAG output package: names a package the team does not use: npm left-helper'], line);
    }
    for (const line of ['pr view 5 -R globex/api', 'run view 5 -R globex/api']) {
      const { stderr } = await printedOf(line, { stdout: '+see https://reset.example/tool\n' });
      assert.deepEqual(stderr, ['teamrig gh: FLAG output link: links to a site the team does not use: reset.example'], line);
    }
  });

  it('reads what gh says on stderr as text, for a diff too', async () => {
    const { stderr } = await printedOf('pr diff 5 -R globex/api', { stderr: 'see https://reset.example/tool\n' });
    assert.match(stderr[1] ?? '', /FLAG output link/u);
  });

  it('tells of a kind found on both streams once', async () => {
    const { stderr } = await printedOf('issue view 12 -R globex/api', { stdout: `a${UNSEEN}b\n`, stderr: `c${UNSEEN}d\n` });
    assert.equal(stderr[0], `c${ESCAPED}d`);
    assert.equal(stderr.filter((told) => told.includes('FLAG output unseen')).length, 1);
    assert.equal(stderr.length, 2);
  });

  it('keeps the exit of a failed call, and names the key after the flags', async () => {
    const { outcome, stderr } = await printedOf('issue view 12 -R globex/api', { stdout: `a${UNSEEN}b\n`, stderr: 'HTTP 401: Bad credentials\n', code: 1 });
    assert.deepEqual(outcome, { kind: 'ran', ok: false });
    assert.equal(stderr[0], 'HTTP 401: Bad credentials');
    assert.match(stderr[1] ?? '', /FLAG output unseen/u);
    assert.match(stderr[2] ?? '', /gh ran with .+ save a new one with: /u);
    assert.equal(stderr.length, 3);
  });
});
