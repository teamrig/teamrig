import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HelperScope, HelperSkip } from '../core/git-credential.ts';
import { FakeWorktreeGit, type FakeGitAnswers } from '../testing/fake-worktrees.ts';
import { helperLine, helperScriptOf, rewireStaleHelper, teamrigHelperScript, wireCredentialHelper, type HelperRequest, type HelperScopeOf } from './credential-helper.ts';

const MAIN = '/src/app';
const ORIGIN = 'https://forge.test/acme/app.git';
const REQUEST: HelperRequest = { mainDir: MAIN, node: '/opt/node/bin/node', execArgv: ['--no-warnings'], script: '/opt/teamrig/main.js', platform: 'linux' };
const WORKTREES: FakeGitAnswers['worktrees'] = [
  { path: MAIN, branch: 'main', locked: undefined, head: undefined },
  { path: '/src/app-t4', branch: 't4', locked: undefined, head: undefined },
];
const SCOPE: HelperScope = { urlPrefix: 'https://forge.test', owner: 'acme' };

/** A scope reader that answers `answer` and records each URL it was asked about. */
function scopeReader(answer: HelperScope | HelperSkip): { scopeOf: HelperScopeOf; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    scopeOf: async (url) => {
      asked.push(url);
      return answer;
    },
  };
}

describe('helperLine', () => {
  it('runs the program, its options and the script by quoted absolute path, then git-credential', () => {
    assert.equal(helperLine(REQUEST), "!'/opt/node/bin/node' '--no-warnings' '/opt/teamrig/main.js' git-credential");
  });

  it('quotes a path holding a space or a quote as one word', () => {
    assert.equal(helperLine({ node: "/opt/my node/node", execArgv: [], script: "/opt/it's/main.js" }), "!'/opt/my node/node' '/opt/it'\\''s/main.js' git-credential");
  });
});

describe('wireCredentialHelper', () => {
  it('resets the helper list for the scope, adds teamrig, and has git send the path', async () => {
    const git = new FakeWorktreeGit({ origin: ORIGIN, worktrees: WORKTREES });
    const reader = scopeReader(SCOPE);
    const end = await wireCredentialHelper(REQUEST, { git, scopeOf: reader.scopeOf });
    assert.deepEqual(end, { kind: 'wired', line: 'git in /src/app now takes the key saved for acme for https://forge.test, through teamrig git-credential, in every worktree of the repository' });
    assert.deepEqual(reader.asked, [ORIGIN]);
    assert.deepEqual(git.steps, [
      `config --local credential.https://forge.test.helper = "", ${JSON.stringify(helperLine(REQUEST))} in /src/app`,
      'config --local credential.https://forge.test.useHttpPath = "true" in /src/app',
    ]);
  });

  it('takes the same steps when run again, so a second worktree add changes nothing', async () => {
    const git = new FakeWorktreeGit({ origin: ORIGIN, worktrees: WORKTREES });
    const ports = { git, scopeOf: scopeReader(SCOPE).scopeOf };
    await wireCredentialHelper(REQUEST, ports);
    const first = [...git.steps];
    await wireCredentialHelper(REQUEST, ports);
    assert.deepEqual(git.steps, [...first, ...first]);
  });

  it('skips a repository with no origin, asking for no scope', async () => {
    const git = new FakeWorktreeGit({ worktrees: WORKTREES });
    const reader = scopeReader(SCOPE);
    assert.deepEqual(await wireCredentialHelper(REQUEST, { git, scopeOf: reader.scopeOf }), { kind: 'skipped', why: '/src/app has no origin remote git could read' });
    assert.deepEqual(reader.asked, []);
    assert.deepEqual(git.steps, []);
  });

  it('skips an origin the scope serves none for, with its reason, changing nothing', async () => {
    const git = new FakeWorktreeGit({ origin: ORIGIN, worktrees: WORKTREES });
    const end = await wireCredentialHelper(REQUEST, { git, scopeOf: scopeReader({ skip: 'no key saved for acme' }).scopeOf });
    assert.deepEqual(end, { kind: 'skipped', why: 'no key saved for acme' });
    assert.deepEqual(git.steps, []);
  });

  for (const [what, request, why] of [
    ['a relative Node.js program', { ...REQUEST, node: 'node' }, 'node is no absolute path, so git would look for it where it runs'],
    ['a relative script', { ...REQUEST, script: 'dist/main.js' }, 'dist/main.js is no absolute path, so git would look for it where it runs'],
    ['a script inside a worktree', { ...REQUEST, script: '/src/app-t4/dist/main.js' }, '/src/app-t4/dist/main.js is inside the worktree /src/app-t4, where a branch could change it: run the installed teamrig'],
    ['a Node.js program inside the main checkout', { ...REQUEST, node: '/src/app/node_modules/.bin/node' }, '/src/app/node_modules/.bin/node is inside the worktree /src/app, where a branch could change it: run the installed teamrig'],
  ] as const) {
    it(`refuses ${what}, changing nothing`, async () => {
      const git = new FakeWorktreeGit({ origin: ORIGIN, worktrees: WORKTREES });
      assert.deepEqual(await wireCredentialHelper(request, { git, scopeOf: scopeReader(SCOPE).scopeOf }), { kind: 'refused', why });
      assert.deepEqual(git.steps, []);
    });
  }

  for (const execArgv of [['--import', './x.mjs'], ['--require=/src/app-t4/x.js'], ['--inspect'], ['--no-warnings', '--env-file=.env']]) {
    it(`refuses node launched with ${execArgv.join(' ')}, changing nothing`, async () => {
      const git = new FakeWorktreeGit({ origin: ORIGIN, worktrees: WORKTREES });
      const end = await wireCredentialHelper({ ...REQUEST, execArgv }, { git, scopeOf: scopeReader(SCOPE).scopeOf });
      if (end.kind !== 'refused') {
        assert.fail(`expected a refusal, got ${end.kind}`);
      }
      assert.match(end.why, /^node runs with .+ at every git fetch and push: run teamrig without them$/u);
      assert.doesNotMatch(end.why, /--no-warnings/u);
      assert.deepEqual(git.steps, []);
    });
  }

  it('wires node launched with options that load no code', async () => {
    const git = new FakeWorktreeGit({ origin: ORIGIN, worktrees: WORKTREES });
    const end = await wireCredentialHelper({ ...REQUEST, execArgv: ['--no-warnings', '--max-old-space-size=4096'] }, { git, scopeOf: scopeReader(SCOPE).scopeOf });
    assert.equal(end.kind, 'wired');
  });

  it('refuses when git cannot list the worktrees, since it cannot tell where teamrig runs from', async () => {
    const git = new FakeWorktreeGit({ origin: ORIGIN });
    const end = await wireCredentialHelper(REQUEST, { git, scopeOf: scopeReader(SCOPE).scopeOf });
    assert.deepEqual(end, { kind: 'refused', why: 'git could not list the worktrees of /src/app, so teamrig cannot tell whether it runs from inside one' });
    assert.deepEqual(git.steps, []);
  });

  it('fails at the first config write git refuses, saying how to undo the section', async () => {
    const git = new FakeWorktreeGit({ origin: ORIGIN, worktrees: WORKTREES, configFailsOn: 'credential.https://forge.test.useHttpPath' });
    const end = await wireCredentialHelper(REQUEST, { git, scopeOf: scopeReader(SCOPE).scopeOf });
    assert.deepEqual(end, {
      kind: 'failed',
      why: 'git config --local credential.https://forge.test.useHttpPath in /src/app: could not lock config file; undo it with git config --local --remove-section credential.https://forge.test there',
    });
    assert.equal(git.steps.length, 2);
  });
});

describe('helperScriptOf (#3693)', () => {
  it('names the kit launcher when there is one, so no update removes what the line runs', () => {
    assert.equal(helperScriptOf('/kit/versions/0.583.0/dist/cli/main.js', '/kit/bin/teamrig.mjs'), '/kit/bin/teamrig.mjs');
  });

  it('names the script running now when there is no kit launcher, as from a source checkout', () => {
    assert.equal(helperScriptOf('/opt/teamrig/dist/cli/main.js', undefined), '/opt/teamrig/dist/cli/main.js');
  });
});

describe('teamrigHelperScript', () => {
  const WINDOWS_OLD = String.raw`C:\Users\me\.teamrig\versions\0.583.0\dist\cli\main.js`;
  const PLUGIN_CACHE = '/home/me/.claude/plugins/cache/teamrig/teamrig/0.582.0/dist/cli/main.js';
  for (const [what, script] of [
    ['a Windows versioned CLI', WINDOWS_OLD],
    ['a plugin-cache CLI', PLUGIN_CACHE],
    ['the kit launcher', '/kit/bin/teamrig.mjs'],
    ['a path holding a quote', "/opt/it's/dist/cli/main.js"],
  ] as const) {
    it(`reads the script of a line teamrig wrote naming ${what}`, () => {
      assert.equal(teamrigHelperScript(helperLine({ node: '/usr/bin/node', execArgv: ['--no-warnings'], script })), script);
    });
  }

  for (const [what, value] of [
    ["gh's helper", '!gh auth git-credential'],
    ["the OS's manager", 'manager'],
    ['the empty reset value', ''],
    ['a quoted line naming another program', "!'/usr/bin/node' '/opt/tool/helper.js' git-credential"],
    ['a line with words after git-credential', "!'/usr/bin/node' '/kit/bin/teamrig.mjs' git-credential --x"],
  ] as const) {
    it(`reads no script from ${what}`, () => {
      assert.equal(teamrigHelperScript(value), undefined);
    });
  }
});

describe('rewireStaleHelper (#3693)', () => {
  const KEY = 'credential.https://forge.test.helper';
  const CURRENT: HelperRequest = { ...REQUEST, script: '/kit/bin/teamrig.mjs' };
  const OLD = helperLine({ ...REQUEST, script: '/kit/versions/0.583.0/dist/cli/main.js' });
  const NEW = helperLine(CURRENT);

  it('writes the current line in place of an old one, keeping the reset and every foreign helper in order', () => {
    const git = new FakeWorktreeGit({ worktrees: WORKTREES, localConfig: [{ key: KEY, value: '' }, { key: KEY, value: OLD }, { key: KEY, value: '!gh auth git-credential' }, { key: 'credential.https://forge.test.usehttppath', value: 'true' }] });
    const end = rewireStaleHelper(CURRENT, git);
    assert.deepEqual(end, { kind: 'wired', line: `git's credential helper in /src/app (${KEY}) now runs /kit/bin/teamrig.mjs, in every worktree of the repository` });
    assert.deepEqual(git.steps, [`config --local ${KEY} = "", ${JSON.stringify(NEW)}, "!gh auth git-credential" in /src/app`]);
  });

  it('keeps one current line where a list held the old line beside it', () => {
    const git = new FakeWorktreeGit({ worktrees: WORKTREES, localConfig: [{ key: KEY, value: '' }, { key: KEY, value: OLD }, { key: KEY, value: NEW }] });
    assert.equal(rewireStaleHelper(CURRENT, git).kind, 'wired');
    assert.deepEqual(git.steps, [`config --local ${KEY} = "", ${JSON.stringify(NEW)} in /src/app`]);
  });

  it('rewrites each URL prefix holding an old line, once each', () => {
    const OTHER = 'credential.https://other.test.helper';
    const git = new FakeWorktreeGit({ worktrees: WORKTREES, localConfig: [{ key: KEY, value: OLD }, { key: OTHER, value: OLD }, { key: OTHER, value: OLD }] });
    assert.equal(rewireStaleHelper(CURRENT, git).kind, 'wired');
    assert.deepEqual(git.steps, [`config --local ${KEY} = ${JSON.stringify(NEW)} in /src/app`, `config --local ${OTHER} = ${JSON.stringify(NEW)} in /src/app`]);
  });

  for (const [what, localConfig] of [
    ['a current line', [{ key: KEY, value: '' }, { key: KEY, value: NEW }]],
    ['no teamrig line', [{ key: KEY, value: '!gh auth git-credential' }]],
    ['no helper at all', []],
  ] as const) {
    it(`skips a repository holding ${what}, writing nothing`, () => {
      const git = new FakeWorktreeGit({ worktrees: WORKTREES, localConfig });
      assert.deepEqual(rewireStaleHelper(CURRENT, git), { kind: 'skipped', why: 'no credential helper of /src/app runs a teamrig other than /kit/bin/teamrig.mjs' });
      assert.deepEqual(git.steps, []);
    });
  }

  it('skips a repository whose config git cannot read', () => {
    const git = new FakeWorktreeGit({ worktrees: WORKTREES });
    assert.deepEqual(rewireStaleHelper(CURRENT, git), { kind: 'skipped', why: 'git could not read the credential helpers of /src/app' });
    assert.deepEqual(git.steps, []);
  });

  it('refuses to name a script inside a worktree, writing nothing', () => {
    const git = new FakeWorktreeGit({ worktrees: WORKTREES, localConfig: [{ key: KEY, value: OLD }] });
    const end = rewireStaleHelper({ ...CURRENT, script: '/src/app-t4/dist/cli/main.js' }, git);
    assert.deepEqual(end, { kind: 'refused', why: '/src/app-t4/dist/cli/main.js is inside the worktree /src/app-t4, where a branch could change it: run the installed teamrig' });
    assert.deepEqual(git.steps, []);
  });

  it('refuses node launched with an option that loads code, writing nothing', () => {
    const git = new FakeWorktreeGit({ worktrees: WORKTREES, localConfig: [{ key: KEY, value: OLD }] });
    assert.equal(rewireStaleHelper({ ...CURRENT, execArgv: ['--import', './x.mjs'] }, git).kind, 'refused');
    assert.deepEqual(git.steps, []);
  });

  it('fails when git refuses the write', () => {
    const git = new FakeWorktreeGit({ worktrees: WORKTREES, localConfig: [{ key: KEY, value: OLD }], configFailsOn: KEY });
    assert.deepEqual(rewireStaleHelper(CURRENT, git), { kind: 'failed', why: `git config --local ${KEY} in /src/app: could not lock config file` });
  });
});
