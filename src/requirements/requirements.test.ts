import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Env } from '../core/home.ts';
import type { PathProbe } from '../core/path-probe.ts';
import type { HostSteps } from '../ports/host/index.ts';
import type { NodeSecurityRow } from './node-security.ts';
import { FakePathProbe } from '../testing/fake-processes.ts';
import { OTHER_STEPS } from '../testing/shipped-steps.ts';
import {
  describeRequirement,
  isAdvice,
  isOlder,
  MIN_GIT,
  MIN_NODE,
  parseVersion,
  requirementsCheck,
  versionText,
  type RequirementDeps,
  type RequirementProblem,
  type RunningHost,
} from './requirements.ts';

const GIT = '/usr/bin/git';
const PATH = '/usr/local/bin:/usr/bin';
/** The variable the made-up host below tells its running version in. */
const OTHER_VERSION = 'OTHER_VERSION';
const CURRENT: Env = { PATH, [OTHER_VERSION]: '3.2.0' };

/** A security table of the spec's own, so a refresh of the shipped one changes no spec here. */
const NODE_SECURITY: readonly NodeSecurityRow[] = [{ major: 24, version: '24.6.1', released: '2030-01-02' }];

/** A made-up AI CLI whose adapter declares its floor, 3.1.0, read from `$OTHER_VERSION`. */
function otherHost(minimum = '3.1.0'): RunningHost {
  const steps: HostSteps = { ...OTHER_STEPS, version: { minimum, running: (env) => env[OTHER_VERSION] } };
  return { name: 'Other CLI', steps };
}

function deps(overrides: Partial<RequirementDeps> = {}): RequirementDeps {
  return { env: CURRENT, platform: 'linux', probe: new FakePathProbe({ files: [GIT] }), nodeVersion: '22.19.0', nodeSecurity: NODE_SECURITY, gitVersion: async () => '2.43.0', host: () => otherHost(), ...overrides };
}

function problems(overrides: Partial<RequirementDeps> = {}): Promise<readonly RequirementProblem[]> {
  return requirementsCheck(deps(overrides)).problems();
}

describe('versions', () => {
  it('reads x.y, x.y.z and a leading v', () => {
    assert.deepEqual(parseVersion('22.18'), { major: 22, minor: 18, patch: 0 });
    assert.deepEqual(parseVersion(' v22.19.1 '), { major: 22, minor: 19, patch: 1 });
    assert.equal(parseVersion('latest'), undefined);
  });

  it('orders by major, then minor, then patch', () => {
    const minimum = { major: 2, minor: 1, patch: 139 };
    assert.equal(isOlder({ major: 2, minor: 1, patch: 138 }, minimum), true);
    assert.equal(isOlder({ major: 2, minor: 1, patch: 139 }, minimum), false);
    assert.equal(isOlder({ major: 2, minor: 2, patch: 0 }, minimum), false);
    assert.equal(isOlder({ major: 1, minor: 9, patch: 999 }, minimum), true);
    assert.equal(isOlder({ major: 24, minor: 0, patch: 0 }, MIN_NODE), false);
  });

  it('keeps the git minimum at the newest git feature teamrig runs: log --diff-merges=remerge, 2.36', () => {
    assert.deepEqual(MIN_GIT, { major: 2, minor: 36, patch: 0 });
  });

  it("keeps the Node.js minimum at package.json's engines.node", () => {
    const engines = /"node":\s*">=([\d.]+)"/.exec(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))?.[1];
    assert.ok(engines !== undefined, 'package.json gives engines.node as >=x.y');
    assert.deepEqual(parseVersion(engines), MIN_NODE);
  });
});

describe('requirementsCheck', () => {
  it('finds nothing when git is on PATH and the AI CLI and Node.js are new enough', async () => {
    assert.deepEqual(await problems(), []);
  });

  it('finds git missing from PATH', async () => {
    assert.deepEqual(await problems({ probe: new FakePathProbe() }), [{ kind: 'git-missing' }]);
  });

  it('finds git.exe on Windows', async () => {
    const probe = new FakePathProbe({ files: ['C:\\Program Files\\Git\\cmd\\git.exe'] });
    assert.deepEqual(await problems({ platform: 'win32', env: { Path: 'C:\\Program Files\\Git\\cmd', [OTHER_VERSION]: '3.2.0' }, probe }), []);
  });

  it('finds a git older than teamrig needs, Windows builds too (#1566)', async () => {
    assert.deepEqual(await problems({ gitVersion: async () => '2.30.2' }), [{ kind: 'git-old', running: '2.30.2' }]);
    assert.deepEqual(await problems({ gitVersion: async () => '2.35.9.windows.1' }), [{ kind: 'git-old', running: '2.35.9' }]);
    assert.deepEqual(await problems({ gitVersion: async () => '2.36.0' }), []);
    assert.deepEqual(await problems({ gitVersion: async () => '2.45.1.windows.1' }), []);
  });

  it('says nothing of a git whose version it cannot read, and asks none of a git not on PATH', async () => {
    assert.deepEqual(await problems({ gitVersion: async () => undefined }), []);
    const unasked = async (): Promise<string> => {
      throw new Error('git version was run');
    };
    assert.deepEqual(await problems({ probe: new FakePathProbe(), gitVersion: unasked }), [{ kind: 'git-missing' }]);
  });

  it("finds the running AI CLI older than its adapter's floor, with the adapter's update step (T5587)", async () => {
    assert.deepEqual(await problems({ env: { ...CURRENT, [OTHER_VERSION]: '3.0.9' } }), [{ kind: 'host-old', host: 'Other CLI', running: '3.0.9', minimum: '3.1.0', update: 'other upgrade' }]);
    assert.deepEqual(await problems({ env: { ...CURRENT, [OTHER_VERSION]: '3.1' } }), []);
  });

  it('says nothing of the AI CLI when no adapter names it, it declares no floor or it tells no running version', async () => {
    assert.deepEqual(await problems({ host: () => undefined }), []);
    assert.deepEqual(await problems({ host: () => ({ name: 'Other CLI', steps: undefined }) }), []);
    assert.deepEqual(await problems({ host: () => ({ name: 'Other CLI', steps: OTHER_STEPS }) }), []);
    assert.deepEqual(await problems({ env: { PATH } }), []);
  });

  it("fails the AI CLI's check, naming the adapter, when its floor is no version", async () => {
    assert.deepEqual(await problems({ host: () => otherHost('latest') }), [
      { kind: 'check-failed', requirement: 'the AI CLI', reason: 'Other CLI\'s adapter names "latest" as its oldest version, which is no version' },
    ]);
  });

  it('finds a Node.js older than package.json supports', async () => {
    assert.deepEqual(await problems({ nodeVersion: '20.11.1' }), [{ kind: 'node-old', running: '20.11.1' }]);
  });

  it("finds a Node.js older than its line's latest security release, and only there (T7510)", async () => {
    const insecure = (running: string): RequirementProblem => ({ kind: 'node-insecure', running, fixed: '24.6.1', released: '2030-01-02' });
    assert.deepEqual(await problems({ nodeVersion: '24.6.0' }), [insecure('24.6.0')]);
    assert.deepEqual(await problems({ nodeVersion: '24.6.1' }), []);
    assert.deepEqual(await problems({ nodeVersion: '24.7.0' }), []);
    assert.deepEqual(await problems({ nodeVersion: '26.0.0' }), [], 'a line the table lacks');
  });

  it('names a Node.js under the minimum once, as too old, whatever the security table holds (T7510)', async () => {
    const nodeSecurity: readonly NodeSecurityRow[] = [{ major: 20, version: '20.20.0', released: '2030-01-02' }];
    assert.deepEqual(await problems({ nodeVersion: '20.11.1', nodeSecurity }), [{ kind: 'node-old', running: '20.11.1' }]);
  });

  it('says nothing of a version it cannot read', async () => {
    assert.deepEqual(await problems({ env: { PATH }, nodeVersion: 'unknown' }), []);
  });

  it('reports every problem at once', async () => {
    const found = await problems({ env: { [OTHER_VERSION]: '2.0.0' }, nodeVersion: '18.20.0' });
    assert.deepEqual(found, [{ kind: 'git-missing' }, { kind: 'host-old', host: 'Other CLI', running: '2.0.0', minimum: '3.1.0', update: 'other upgrade' }, { kind: 'node-old', running: '18.20.0' }]);
  });

  it('turns a check that throws into a check-failed problem and still runs the others', async () => {
    const failing: PathProbe = {
      kind: async () => {
        throw new Error('EACCES: permission denied');
      },
    };
    const found = await problems({ probe: failing, nodeVersion: '20.0.0' });
    assert.deepEqual(found, [
      { kind: 'check-failed', requirement: 'git', reason: 'EACCES: permission denied' },
      { kind: 'node-old', running: '20.0.0' },
    ]);
  });
});

describe('isAdvice', () => {
  it('holds only for the Node.js that misses security fixes: teamrig runs on it all the same (T7510)', () => {
    assert.equal(isAdvice({ kind: 'node-insecure', running: '24.6.0', fixed: '24.6.1', released: '2030-01-02' }), true);
    assert.equal(isAdvice({ kind: 'node-old', running: '20.11.1' }), false);
    assert.equal(isAdvice({ kind: 'git-missing' }), false);
  });
});

describe('describeRequirement', () => {
  const WORDS = { command: 'teamrig', host: 'Claude Code' };

  it('names the security release to install, and to let running work end first (T7510)', () => {
    assert.equal(
      describeRequirement({ kind: 'node-insecure', running: '24.6.0', fixed: '24.6.1', released: '2030-01-02' }, WORDS),
      'Node.js 24.6.0 misses the security fixes of 24.6.1 (2030-01-02): let running turns and queued steps end, install Node.js 24.6.1 or a later release of its line from nodejs.org, then restart Claude Code.',
    );
  });

  it('says what is wrong, then the fix, in plain words', () => {
    assert.equal(describeRequirement({ kind: 'git-missing' }, WORDS), 'git is not installed or not on PATH, and teamrig needs it: install it from git-scm.com, then restart Claude Code.');
    assert.equal(
      describeRequirement({ kind: 'node-old', running: '20.11.1' }, WORDS),
      'Node.js 20.11.1 is older than teamrig supports (22.18.0 or later): install the current LTS from nodejs.org, then restart Claude Code.',
    );
    assert.equal(
      describeRequirement({ kind: 'git-old', running: '2.30.2' }, WORDS),
      'git 2.30.2 is older than teamrig needs (2.36.0 or later): install a newer git from git-scm.com, then restart Claude Code.',
    );
    assert.equal(describeRequirement({ kind: 'check-failed', requirement: 'git', reason: 'EACCES' }, WORDS), 'The teamrig check for git failed (EACCES).');
  });

  it('tells the person to restart the AI CLI they run, or to open a new terminal when none is known (T5587)', () => {
    assert.match(describeRequirement({ kind: 'git-missing' }, { command: 'teamrig', host: 'Codex CLI' }), /, then restart Codex CLI\.$/);
    assert.match(describeRequirement({ kind: 'git-missing' }, { command: 'teamrig', host: undefined }), /, then open a new terminal\.$/);
  });

  it("names an old AI CLI's own floor and update step, and restarts that AI CLI", () => {
    assert.equal(
      describeRequirement({ kind: 'host-old', host: 'Codex CLI', running: '0.40.0', minimum: '0.50.0', update: 'npm install -g @openai/codex' }, { command: 'teamrig', host: undefined }),
      'Codex CLI 0.40.0 is older than teamrig needs (0.50.0 or later): run npm install -g @openai/codex, then restart Codex CLI.',
    );
  });
});
