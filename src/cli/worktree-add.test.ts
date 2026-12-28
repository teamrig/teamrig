import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { cliLauncherPath } from '../restore/cli-launcher.ts';
import { APP, CliHarness, HIDING_HOSTS, KIT, TEAM, type CliResult } from '../testing/cli-harness.ts';
import { FakeCredentials } from '../testing/fake-credentials.ts';
import { FakeHttp } from '../testing/fake-http.ts';
import { FakeHooks } from '../testing/fake-hooks.ts';
import { FakeWorktreeFiles, FakeWorktreeGit, type FakeGitAnswers } from '../testing/fake-worktrees.ts';
import { NO_PATHS_HOST } from '../testing/host.ts';
import { helperLine } from '../worktree/credential-helper.ts';
import type { WorktreePorts } from '../worktree/remove.ts';
import { EXIT, type SelfLocation } from './runtime.ts';

const SETUP = ['node', 'tools/link-modules.ts'];
const MAIN = resolve('/w/main');
/** A session's project folder, where its team's pointer is, as a session in the team runs with. */
const IN_TEAM = { CLAUDE_PROJECT_DIR: APP };
/** The team's app repository, its worktrees in /w/wt and linked to its modules by SETUP. */
const LISTED = { ...TEAM, delivery: { repos: { app: { mainCheckout: '/w/main', worktreeFolder: '../wt', worktreeSetup: SETUP }, web: { mainCheckout: '/w/web' } } } };

/** What worktree add says of git's credential helper in a repository whose origin it cannot read. */
const NO_ORIGIN = `NOTE git's credential helper left as it was: ${MAIN} has no origin remote git could read`;

/** A repository whose main checkout is /w/main, run from its worktree /w/t4, with origin/HEAD naming origin/main. */
function world(answers: FakeGitAnswers = {}): { git: FakeWorktreeGit; ports: WorktreePorts } {
  const git = new FakeWorktreeGit({
    worktrees: [
      { path: '/w/main', branch: 'main', locked: undefined, head: undefined },
      { path: '/w/t4', branch: 't4', locked: undefined, head: undefined },
    ],
    defaultBase: 'origin/main',
    branches: ['main', 't4'],
    ...answers,
  });
  return { git, ports: { git, files: new FakeWorktreeFiles() } };
}

describe('runCli: worktree add (T1305)', () => {
  it('adds the worktree in the main checkout’s .claude/worktrees and runs no setup, with no team set up', async () => {
    const { git, ports } = world();
    const path = join(MAIN, '.claude', 'worktrees', 't9-parser');
    const result = await new CliHarness(null, null).run(['worktree', 'add', 't9/parser'], { worktrees: ports, cwd: '/w/t4' });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(result.stdout, [`added the worktree ${path} on the new branch t9/parser, from origin/main as just fetched`, `OK added ${path}`, NO_ORIGIN]);
    assert.deepEqual(git.steps, [`fetch origin main in ${MAIN}`, `worktree add -b t9/parser ${path} origin/main in ${MAIN}`]);
  });

  it('takes the folder and setup of the repository delivery.repos lists by its main checkout', async () => {
    const { git, ports } = world();
    const hooks = new FakeHooks().answer(SETUP, { lines: ['linked node_modules'] });
    const path = resolve('/w/wt', 'feat-t9-parser');
    const result = await new CliHarness(LISTED).run(['worktree', 'add', 'feat/t9-parser'], { worktrees: ports, hooks, cwd: '/w/t4', env: IN_TEAM });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(result.stdout.slice(1), ['linked node_modules', 'ran its setup node tools/link-modules.ts', `OK added ${path}`, NO_ORIGIN]);
    assert.deepEqual(git.steps.slice(1), [`worktree add -b feat/t9-parser ${path} origin/main in ${MAIN}`]);
    assert.equal(hooks.ran[0]?.cwd, path);
    assert.equal(hooks.ran[0]?.env['TEAMRIG_MAIN_CHECKOUT'], MAIN);
  });

  it('runs the setup without the credential variables delivery.passEnv does not name', async () => {
    const { ports } = world();
    const hooks = new FakeHooks().answer(SETUP, { lines: [] });
    const config = { ...LISTED, delivery: { ...LISTED.delivery, passEnv: ['NPM_TOKEN'] } };
    const env = { ...IN_TEAM, GH_TOKEN: 'not-a-real-credential', NPM_TOKEN: 'not-a-real-credential' };
    const result = await new CliHarness(config).run(['worktree', 'add', 'feat/t9-parser'], { worktrees: ports, hooks, cwd: '/w/t4', env });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual([hooks.ran[0]?.env['GH_TOKEN'], hooks.ran[0]?.env['NPM_TOKEN']], [undefined, 'not-a-real-credential']);
  });

  it('runs the setup without the variables a pinned terminal host says hold its secret', async () => {
    const { ports } = world();
    const hooks = new FakeHooks().answer(SETUP, { lines: [] });
    const env = { ...IN_TEAM, TERM_CHANNEL: 'not-a-real-secret', TERM: 'xterm' };
    const result = await new CliHarness({ ...LISTED, ...HIDING_HOSTS }).run(['worktree', 'add', 'feat/t9-parser'], { worktrees: ports, hooks, cwd: '/w/t4', env });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual([hooks.ran[0]?.env['TERM_CHANNEL'], hooks.ran[0]?.env['TERM']], [undefined, 'xterm']);
  });

  it('adds to the repository --repo names from any folder, and refuses one the team does not list', async () => {
    const { git, ports } = world({ worktrees: undefined });
    const kit = new CliHarness(LISTED);
    const web = await kit.run(['worktree', 'add', 'feat/t9-page', '--repo', 'web'], { worktrees: ports, cwd: '/elsewhere', env: IN_TEAM });
    assert.equal(web.code, EXIT.ok, web.stdout.join('\n'));
    assert.deepEqual(git.steps.slice(1), [`worktree add -b feat/t9-page ${join(resolve('/w/web'), '.claude', 'worktrees', 'feat-t9-page')} origin/main in ${resolve('/w/web')}`]);
    const unknown = await kit.run(['worktree', 'add', 't9-page', '--repo', 'docs'], { worktrees: ports, cwd: '/elsewhere', env: IN_TEAM });
    assert.equal(unknown.code, EXIT.refused);
    assert.deepEqual(unknown.stdout, ['REFUSED team app has no delivery.repos.docs: it lists app, web']);
  });

  it('on a host whose folders teamrig does not know, refuses a repository with no worktreeFolder before any change, and adds to one that sets it', async () => {
    const { git, ports } = world();
    const refused = await new CliHarness(null, null).run(['worktree', 'add', 't9/parser'], { worktrees: ports, cwd: '/w/t4', host: NO_PATHS_HOST });
    assert.equal(refused.code, EXIT.refused);
    assert.deepEqual(refused.stdout, [`REFUSED no worktree folder is set for ${MAIN} and the host names none: set worktreeFolder in its delivery.repos entry`]);
    assert.deepEqual(git.steps, []);
    const hooks = new FakeHooks().answer(SETUP, { lines: [] });
    const listed = await new CliHarness(LISTED).run(['worktree', 'add', 'feat/t9-parser'], { worktrees: ports, hooks, cwd: '/w/t4', env: IN_TEAM, host: NO_PATHS_HOST });
    assert.equal(listed.code, EXIT.ok, listed.stdout.join('\n'));
    assert.deepEqual(git.steps.slice(1), [`worktree add -b feat/t9-parser ${resolve('/w/wt', 'feat-t9-parser')} origin/main in ${MAIN}`]);
  });

  it('refuses --repo outside a team, and a folder in no repository without it', async () => {
    const { git, ports } = world({ worktrees: undefined });
    const outside = await new CliHarness(null, null).run(['worktree', 'add', 't9-page', '--repo', 'web'], { worktrees: ports, cwd: '/elsewhere' });
    assert.equal(outside.code, EXIT.refused);
    assert.match(outside.stdout[0] ?? '', /^REFUSED --repo names a repository in a team's delivery.repos, and .* is in no team: run it in the repository instead$/);
    const loose = await new CliHarness(LISTED).run(['worktree', 'add', 't9-page'], { worktrees: ports, cwd: '/elsewhere', env: IN_TEAM });
    assert.equal(loose.code, EXIT.refused);
    assert.match(loose.stdout[0] ?? '', /^REFUSED .* is in no git repository: run it in one, or give --repo <name>$/);
    assert.deepEqual(git.steps, []);
  });

  it('refuses a branch that exists before any change, and fails a setup that fails, keeping the worktree', async () => {
    const taken = world({ branches: ['main', 'feat/t9-parser'] });
    const refused = await new CliHarness(LISTED).run(['worktree', 'add', 'feat/t9-parser'], { worktrees: taken.ports, cwd: '/w/t4', env: IN_TEAM });
    assert.equal(refused.code, EXIT.refused);
    assert.deepEqual(refused.stdout, [`REFUSED branch feat/t9-parser already exists in ${MAIN}: give a new branch name`]);
    assert.deepEqual(taken.git.steps, []);
    const { ports } = world();
    const hooks = new FakeHooks().answer(SETUP, { end: 2 });
    const failed = await new CliHarness(LISTED).run(['worktree', 'add', 'feat/t9-parser'], { worktrees: ports, hooks, cwd: '/w/t4', env: IN_TEAM });
    assert.equal(failed.code, EXIT.failed);
    assert.match(failed.stdout.at(-1) ?? '', /^FAILED its setup node tools\/link-modules.ts exited 2; the worktree stays at .*t9-parser: finish its setup by hand/);
  });

  it("refuses a new branch off the team's pattern before any change, takes it with delivery.branches.enforce false, and checks none outside a team (#1433)", async () => {
    const { git, ports } = world();
    const refused = await new CliHarness(LISTED).run(['worktree', 'add', 't9-parser'], { worktrees: ports, cwd: '/w/t4', env: IN_TEAM });
    assert.equal(refused.code, EXIT.refused);
    assert.deepEqual(refused.stdout, [
      'REFUSED "t9-parser" does not match the branch pattern {type}/{id}-{slug} (delivery.branches), such as feat/t12-parser; delivery.branches.enforce false lets any name through: give a name that does, or --task <T id> to name it from its task',
    ]);
    assert.deepEqual(git.steps, []);
    const off = { ...LISTED, delivery: { ...LISTED.delivery, branches: { enforce: false } } };
    const hooks = new FakeHooks().answer(SETUP, { lines: [] });
    const taken = await new CliHarness(off).run(['worktree', 'add', 't9-parser'], { worktrees: ports, hooks, cwd: '/w/t4', env: IN_TEAM });
    assert.equal(taken.code, EXIT.ok, taken.stdout.join('\n'));
    assert.equal(git.steps.at(-1), `worktree add -b t9-parser ${resolve('/w/wt', 't9-parser')} origin/main in ${MAIN}`);
  });
});

describe("runCli: worktree add makes teamrig git's credential helper (T4897)", () => {
  const ORIGIN = 'https://github.com/acme/app.git';
  const HELPER = `credential.https://github.com.helper`;
  // GitHub's answer to git's push request for acme/app with the saved key: a ref list unless a test says otherwise.
  const RECEIVE = 'https://github.com/acme/app.git/info/refs?service=git-receive-pack';
  const canPush = (): FakeHttp => new FakeHttp().answers('GET', RECEIVE, 200, '', { 'content-type': 'application/x-git-receive-pack-advertisement' });
  const add = async (answers: FakeGitAnswers, options: { readonly credentials?: FakeCredentials; readonly self?: SelfLocation; readonly http?: FakeHttp } = {}): Promise<{ git: FakeWorktreeGit; result: CliResult }> => {
    const { git, ports } = world(answers);
    const credentials = options.credentials ?? new FakeCredentials().saves('teamrig-gh-acme', 'acme-key');
    const result = await new CliHarness(null, null).run(['worktree', 'add', 't9/parser'], { worktrees: ports, cwd: '/w/t4', credentials, http: options.http ?? canPush(), ...(options.self === undefined ? {} : { self: options.self }) });
    return { git, result };
  };

  it("sets the helper for github.com in the repository's config when the saved key can push there, never printing the key", async () => {
    const credentials = new FakeCredentials().saves('teamrig-gh-acme', 'acme-key');
    const { git, result } = await add({ origin: ORIGIN }, { credentials });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.equal(result.stdout.at(-1), `OK git in ${MAIN} now takes the key saved for acme for https://github.com, through teamrig git-credential, in every worktree of the repository`);
    assert.deepEqual(git.steps.filter((step) => step.startsWith('config')).map((step) => step.split(' = ')[0]), [`config --local ${HELPER}`, 'config --local credential.https://github.com.useHttpPath']);
    assert.match(git.steps.find((step) => step.startsWith(`config --local ${HELPER}`)) ?? '', / = "", "!'.+' git-credential" in /u);
    assert.doesNotMatch(result.stdout.join('\n'), /acme-key/u);
  });

  // An update removes the folder of the version that wrote the line, so a line naming it fails every later fetch and push.
  it('names the kit launcher, not the versioned script running now, when the kit home has one (#3693)', async () => {
    const { git, ports } = world({ origin: ORIGIN });
    const kit = new CliHarness(null, null);
    await kit.files.write(cliLauncherPath(KIT), 'the launcher');
    const self: SelfLocation = { node: '/usr/bin/node', script: '/kit/versions/0.583.0/dist/cli/main.js', execArgv: [] };
    const credentials = new FakeCredentials().saves('teamrig-gh-acme', 'acme-key');
    const result = await kit.run(['worktree', 'add', 't9/parser'], { worktrees: ports, cwd: '/w/t4', credentials, http: canPush(), self });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    const line = helperLine({ ...self, script: cliLauncherPath(KIT) });
    assert.ok(git.steps.includes(`config --local ${HELPER} = "", ${JSON.stringify(line)} in ${MAIN}`), git.steps.join('\n'));
  });

  it('leaves git as it was, the worktree added, for an owner with no saved key', async () => {
    const { git, result } = await add({ origin: 'https://github.com/other/app.git' });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout.at(-1) ?? '', /^NOTE git's credential helper left as it was: /u);
    assert.deepEqual(git.steps.filter((step) => step.startsWith('config')), []);
  });

  it('refuses to name a teamrig script inside a worktree, the worktree added', async () => {
    const { git, result } = await add({ origin: ORIGIN }, { self: { node: '/usr/bin/node', script: '/w/t4/dist/cli/main.js', execArgv: [] } });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout.at(-1) ?? '', /^NOTE git's credential helper left as it was, REFUSED: .*main\.js is inside the worktree \/w\/t4/u);
    assert.deepEqual(git.steps.filter((step) => step.startsWith('config')), []);
  });

  // A saved key GitHub refuses the push for (pull-request rights, no Contents write) would
  // be git's only helper in every worktree, each push a 403: the worktree is made, git left as it was, and it says why.
  it('leaves git as it was, the worktree added, for a saved key that cannot push to the origin', async () => {
    const http = new FakeHttp().answers('GET', RECEIVE, 403, 'Write access to repository not granted.');
    const { git, result } = await add({ origin: ORIGIN }, { credentials: new FakeCredentials().saves('teamrig-gh-acme.app', 'pr-only-key'), http });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout.at(-1) ?? '', /^NOTE git's credential helper left as it was: the key saved as teamrig-gh-acme\.app cannot push to acme\/app .*HTTP 403/u);
    assert.deepEqual(git.steps.filter((step) => step.startsWith('config')), []);
    assert.doesNotMatch(result.stdout.join('\n'), /pr-only-key/u);
  });

  it('leaves git as it was, the worktree added, when GitHub cannot be asked', async () => {
    const http = new FakeHttp().failsOn('GET', RECEIVE, 'the server could not be reached (ENOTFOUND)');
    const { git, result } = await add({ origin: ORIGIN }, { http });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout.at(-1) ?? '', /^NOTE git's credential helper left as it was: teamrig could not tell whether/u);
    assert.deepEqual(git.steps.filter((step) => step.startsWith('config')), []);
  });

  it('fails when git refuses a config write, saying how to undo it', async () => {
    const { result } = await add({ origin: ORIGIN, configFailsOn: HELPER });
    assert.equal(result.code, EXIT.failed);
    assert.match(result.stdout.at(-1) ?? '', /^FAILED git config --local .* undo it with git config --local --remove-section credential\.https:\/\/github\.com there$/u);
  });
});

describe('runCli: worktree add --task names the branch by delivery.branches (T2690)', () => {
  /** Team app with T1, alpha's task "Parse the input (T0)", and T2, a bug filed as Maintenance with issue #933. */
  async function teamWorld(config: JsonRecord = LISTED): Promise<CliHarness> {
    const kit = new CliHarness(config);
    for (const fields of [
      ['--title', 'Parse the input (T0)'],
      ['--title', 'Login loop', '--type', 'bug', '--class', 'Maintenance', '--ref', 'gh:acme/app#933'],
    ]) {
      const added = await kit.run(['add', '--session', 'lead', '--owner', 'alpha', '--description', 'Do it.', '--priority', 'p1', ...fields]);
      assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
    }
    return kit;
  }

  it("makes a task's branch feat/<id>-<slug> and a bug's fix/..., the folder named after it", async () => {
    const kit = await teamWorld();
    const { git, ports } = world();
    const hooks = new FakeHooks().answer(SETUP, { lines: [] });
    const feat = await kit.run(['worktree', 'add', '--task', 'T1'], { worktrees: ports, hooks, cwd: '/w/t4', env: IN_TEAM });
    assert.equal(feat.code, EXIT.ok, feat.stdout.join('\n'));
    const fix = await kit.run(['worktree', 'add', '--task', 'T2'], { worktrees: ports, hooks, cwd: '/w/t4', env: IN_TEAM });
    assert.equal(fix.code, EXIT.ok, fix.stdout.join('\n'));
    assert.deepEqual(
      git.steps.filter((step) => step.startsWith('worktree add')),
      [`worktree add -b feat/t1-parse-the-input ${resolve('/w/wt', 'feat-t1-parse-the-input')} origin/main in ${MAIN}`, `worktree add -b fix/t2-login-loop ${resolve('/w/wt', 'fix-t2-login-loop')} origin/main in ${MAIN}`],
    );
  });

  it("takes --type, the work class's branch type and the team's own pattern", async () => {
    const branches = { pattern: '{session}/{type}/{id}-gh{issue}', classes: { Maintenance: 'chore' } };
    const kit = await teamWorld({ ...LISTED, delivery: { ...LISTED.delivery, branches } });
    const { git, ports } = world();
    const hooks = new FakeHooks().answer(SETUP, { lines: [] });
    const chore = await kit.run(['worktree', 'add', '--task', 'T2'], { worktrees: ports, hooks, cwd: '/w/t4', env: IN_TEAM });
    assert.equal(chore.code, EXIT.ok, chore.stdout.join('\n'));
    const docs = await kit.run(['worktree', 'add', '--task', 'T2', '--type', 'docs'], { worktrees: ports, hooks, cwd: '/w/t4', env: IN_TEAM });
    assert.equal(docs.code, EXIT.ok, docs.stdout.join('\n'));
    assert.deepEqual(
      git.steps.filter((step) => step.startsWith('worktree add')).map((step) => step.split(' ')[3]),
      ['alpha/chore/t2-gh933', 'alpha/docs/t2-gh933'],
    );
    const noIssue = await kit.run(['worktree', 'add', '--task', 'T1'], { worktrees: ports, hooks, cwd: '/w/t4', env: IN_TEAM });
    assert.equal(noIssue.code, EXIT.refused);
    assert.deepEqual(noIssue.stdout, ['REFUSED the branch pattern {session}/{type}/{id}-gh{issue} names {issue}, which this task has none of: give a branch name instead']);
  });

  it('refuses a task the register lacks, and --task outside a team, before any change', async () => {
    const { git, ports } = world();
    const missing = await (await teamWorld()).run(['worktree', 'add', '--task', 'T9'], { worktrees: ports, cwd: '/w/t4', env: IN_TEAM });
    assert.equal(missing.code, EXIT.refused);
    assert.deepEqual(missing.stdout, ["REFUSED team app's register has no T9"]);
    const outside = await new CliHarness(null, null).run(['worktree', 'add', '--task', 'T1'], { worktrees: ports, cwd: '/w/t4' });
    assert.equal(outside.code, EXIT.refused);
    assert.match(outside.stdout[0] ?? '', /^REFUSED --task names a task on a team's register, and .* is in no team: give a branch name instead$/);
    assert.deepEqual(git.steps, []);
  });

  it('takes a branch name or --task, not both, --type only with --task, and a branch type and task id as typed', async () => {
    const kit = await teamWorld();
    const { git, ports } = world();
    for (const argv of [
      ['worktree', 'add', 't9-x', '--task', 'T1'],
      ['worktree', 'add', 't9-x', '--type', 'fix'],
      ['worktree', 'add', '--task', 'T1', '--type', 'Fix/x'],
      ['worktree', 'add', '--task', 'twelve'],
    ]) {
      const result = await kit.run(argv, { worktrees: ports, cwd: '/w/t4', env: IN_TEAM });
      assert.equal(result.code, EXIT.usage, argv.join(' '));
    }
    assert.deepEqual(git.steps, []);
  });
});
