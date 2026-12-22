import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { bash, CliHarness, decisionOf, reasonOf, RENAMES_PATH, TEAM, TEAM_HOME, type CliResult } from '../../testing/cli-harness.ts';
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

describe('hook exec-guard: the public-text check reads a named file capped (#3599)', () => {
  const ON = { ...TEAM, publicText: { enabled: true, words: ['bluefin'] } };

  it('reads a regular file up to the cap, and counts a longer one as unreadable', async () => {
    const kit = new CliHarness(ON);
    // The hook reads a named file at resolve(cwd, name): on Windows `/notes/x` is `D:\notes\x`, so the fixtures sit there too.
    await kit.files.write(resolve('/notes/small.md'), 'about bluefin\n');
    await kit.files.write(resolve('/notes/big.md'), 'a'.repeat(1024 * 1024 + 1));
    const small = (await guard(kit, 'gh issue comment 7 --body-file /notes/small.md')).stdout.join('\n');
    assert.match(small, /--body-file holds owner word at 1:7/);
    const big = (await guard(kit, 'gh issue comment 7 --body-file /notes/big.md')).stdout.join('\n');
    assert.match(big, /--body-file names a file the check cannot read/);
  });

  it("answers from a kept private answer in the team's state, reading only its number entries, with no lookup", async () => {
    const kit = new CliHarness(ON);
    const until = kit.clock.now() + 30 * 60_000;
    await kit.files.write(join(TEAM_HOME, 'state', 'public-text-visibility.json'), `${JSON.stringify({ 'acme/notes': until, 'acme/web': 'private' })}\n`);
    assert.deepEqual((await guard(kit, 'gh issue comment 7 --body bluefin -R acme/notes')).stdout, []);
  });
});
