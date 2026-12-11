import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bash, CliHarness, decisionOf, reasonOf, RENAMES_PATH, TEAM, type CliResult } from '../../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../../testing/faulty-files.ts';

const ALPHA = { TEAMRIG_SESSION: 'alpha' };

/** The exec guard's hook on a Bash line, as tab alpha. */
const guard = (kit: CliHarness, command: string, files?: FaultyFiles): Promise<CliResult> =>
  kit.run(['hook', 'exec-guard'], { stdin: bash(command), env: ALPHA, ...(files === undefined ? {} : { files }) });

describe('hook exec-guard: who the tab is', () => {
  it('refuses a review from a tab whose team config does not load, saying so', async () => {
    const result = await guard(new CliHarness('{ not json'), 'teamrig exec approve R1 --session alpha');
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result) ?? '', /the team config did not load/);
  });

  it('refuses a review when the roster cannot be read, naming the error, and never throws', async () => {
    const kit = new CliHarness();
    const files = new FaultyFiles(kit.files).fail('read', RENAMES_PATH, systemError('EACCES'));
    const result = await guard(kit, 'teamrig exec approve R1 --session alpha', files);
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result) ?? '', /the guard could not read the roster \(EACCES: simulated\)/);
  });
});

describe("hook exec-guard: a gh write on the team's repositories", () => {
  const GITHUB_TEAM = { ...TEAM, github: { repos: ['acme/web'] } };

  it("refuses a gh write that names no repository when the folder's remotes cannot be read", async () => {
    const result = await guard(new CliHarness(GITHUB_TEAM), 'gh issue close 7');
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result) ?? '', /writes on the repository of the folder it runs in \(or `GH_REPO`\), which the guard cannot read/);
  });

  it('refuses a gh write on a team repository it names, and lets one on another repository be', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    assert.match(reasonOf(await guard(kit, 'gh issue close 7 -R acme/web')) ?? '', /writes on acme\/web, a repository of the team/);
    assert.deepEqual((await guard(kit, 'gh issue close 7 -R someone/else')).stdout, []);
  });
});
