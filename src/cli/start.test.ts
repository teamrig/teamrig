import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostSource } from '../composition/host-ports.ts';
import { unsupported } from '../ports/host/index.ts';
import { join, resolve } from 'node:path';
import { cliLauncherPath } from '../restore/cli-launcher.ts';
import { APP, CliHarness, KIT, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { FakeMergeGit, MAIN_CHECKOUT } from '../testing/fake-merge-git.ts';
import { FakeWorktreeFiles, FakeWorktreeGit, type FakeGitAnswers } from '../testing/fake-worktrees.ts';
import { SHIPPED_HOST } from '../testing/host.ts';
import { helperLine } from '../worktree/credential-helper.ts';
import { EXIT, type SelfLocation } from './runtime.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** T1 owned by alpha and T2 by bravo, both overdue two days later, and a line from bravo in alpha's inbox. */
async function overdueTeam(): Promise<CliHarness> {
  const kit = new CliHarness();
  await kit.run(['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p2', '--due', '2030-01-08', '--session', 'alpha']);
  await kit.run(['add', '--title', 'Ship the docs', '--description', 'what and why', '--priority', 'p2', '--owner', 'bravo', '--due', '2030-01-08', '--session', 'alpha']);
  kit.clock.advance(2 * DAY_MS);
  await kit.run(['inbox', 'add', '--to', 'alpha', '--text', 'the docs moved to the wiki', '--session', 'bravo']);
  return kit;
}

function checkPart(stdout: readonly string[]): string[] {
  const from = stdout.findIndex((line) => line.startsWith('CHECK '));
  return stdout.slice(from, -1);
}

describe("runCli: start re-wires a team repository's old git credential helper (#3693)", () => {
  const MAIN = resolve('/w/main');
  const KEY = 'credential.https://github.com.helper';
  const SELF: SelfLocation = { node: '/usr/bin/node', script: '/kit/versions/0.584.0/dist/cli/main.js', execArgv: [] };
  const OLD = helperLine({ ...SELF, script: '/kit/versions/0.583.0/dist/cli/main.js' });
  const repoTeam = (): CliHarness => new CliHarness({ ...TEAM, delivery: { repos: { app: { mainCheckout: '/w/main' } } } });
  const gitWith = (localConfig: FakeGitAnswers['localConfig']): FakeWorktreeGit =>
    new FakeWorktreeGit({ worktrees: [{ path: '/w/main', branch: 'main', locked: undefined, head: undefined }], localConfig });

  it('writes the kit launcher in place of a line naming a removed version, before the rest of the start', async () => {
    const kit = repoTeam();
    await kit.files.write(cliLauncherPath(KIT), 'the launcher');
    const git = gitWith([{ key: KEY, value: '' }, { key: KEY, value: OLD }]);
    const started = await kit.run(['start', '--session', 'alpha'], { worktrees: { git, files: new FakeWorktreeFiles() }, self: SELF });
    assert.equal(started.code, EXIT.ok, [...started.stdout, ...started.stderr].join('\n'));
    const line = helperLine({ ...SELF, script: cliLauncherPath(KIT) });
    assert.deepEqual(git.steps, [`config --local ${KEY} = "", ${JSON.stringify(line)} in ${MAIN}`]);
    assert.ok(started.stdout.includes(`OK git's credential helper in ${MAIN} (${KEY}) now runs ${cliLauncherPath(KIT)}, in every worktree of the repository`), started.stdout.join('\n'));
  });

  it('says nothing of a repository whose helper is already current', async () => {
    const kit = repoTeam();
    const git = gitWith([{ key: KEY, value: helperLine(SELF) }]);
    const started = await kit.run(['start', '--session', 'alpha'], { worktrees: { git, files: new FakeWorktreeFiles() }, self: SELF });
    assert.equal(started.code, EXIT.ok);
    assert.deepEqual(git.steps, []);
    assert.ok(![...started.stdout, ...started.stderr].some((text) => text.includes('credential helper')), started.stdout.join('\n'));
  });

  it('warns, the start going on, when git refuses the write', async () => {
    const kit = repoTeam();
    const git = new FakeWorktreeGit({ worktrees: [{ path: '/w/main', branch: 'main', locked: undefined, head: undefined }], localConfig: [{ key: KEY, value: OLD }], configFailsOn: KEY });
    const started = await kit.run(['start', '--session', 'alpha'], { worktrees: { git, files: new FakeWorktreeFiles() }, self: SELF });
    assert.equal(started.code, EXIT.ok);
    assert.ok(started.stderr.includes(`WARN git's credential helper in ${MAIN} names an old teamrig: git config --local ${KEY} in ${MAIN}: could not lock config file`), started.stderr.join('\n'));
  });
});

describe('runCli: start prints the start of a work block in one call', () => {
  it("gives a session the time, its inbox marked read, its own tasks and flags, then the week's use", async () => {
    const kit = await overdueTeam();
    const started = await kit.run(['start', '--session', 'alpha']);
    assert.equal(started.code, EXIT.ok, started.stdout.join('\n'));
    const { stdout } = started;
    assert.equal(stdout[0], 'START alpha, Thu 01-10 10:00 UTC');
    assert.equal((await kit.run(['start', '--session', 'alpha'], { timeZone: 'Asia/Jerusalem' })).stdout[0], 'START alpha, Thu 01-10 12:00 IST', "on the team's clock");
    assert.match(stdout[1] ?? '', /bravo: the docs moved to the wiki$/);
    assert.match(stdout[2] ?? '', /^READ alpha: 1 new line, shown above/);
    assert.match(stdout[3] ?? '', /^LIST 1 task\(s\)/);
    assert.match(checkPart(stdout)[0] ?? '', /^CHECK [1-9]\d* flag\(s\), alpha's tasks and skills, /);
    assert.ok(checkPart(stdout).some((line) => /\bT1\b/.test(line)), checkPart(stdout).join('\n'));
    assert.ok(!stdout.some((line) => /\bT2\b/.test(line)), stdout.join('\n'));
    assert.match(stdout.at(-1) ?? '', /^Week: /);

    const again = await kit.run(['inbox', 'read', '--session', 'alpha']);
    assert.match(again.stdout[0] ?? '', /^READ alpha: nothing new/);
  });

  it('prints every task field and every flag in full with --all, as the short forms offer', async () => {
    const kit = await overdueTeam();
    const short = await kit.run(['start', '--session', 'alpha']);
    assert.ok(short.stdout.some((line) => line.includes('--all for every')));
    const full = await kit.run(['start', '--session', 'alpha', '--all']);
    assert.equal(full.code, EXIT.ok, full.stdout.join('\n'));
    assert.ok(!full.stdout.some((line) => line.includes('--all for every')), full.stdout.join('\n'));
    assert.ok(full.stdout.some((line) => /\bT1\b/.test(line)) && !full.stdout.some((line) => /\bT2\b/.test(line)), full.stdout.join('\n'));
  });

  it("ends the lead's start with the account's resets in stock, and no other session's (T2450)", async () => {
    const resets = [{ kind: 'fable', count: 3, expiresUtc: '2030-03-01 08:00', usedUtc: ['2030-01-02 09:00'] }];
    const kit = new CliHarness({ ...TEAM, budget: { resets } });
    const lead = await kit.run(['start', '--session', 'lead']);
    assert.equal(lead.code, EXIT.ok, lead.stdout.join('\n'));
    assert.match(lead.stdout.at(-2) ?? '', /^Week: /);
    assert.equal(lead.stdout.at(-1), 'Resets in stock: fable 2 left, the next expiring 2030-03-01 08:00 UTC (in 51 days).');
    assert.match((await kit.run(['start', '--session', 'alpha'])).stdout.at(-1) ?? '', /^Week: /);
  });

  it("gives the lead every task's flags", async () => {
    const kit = await overdueTeam();
    const started = await kit.run(['start', '--session', 'lead']);
    assert.equal(started.code, EXIT.ok, started.stdout.join('\n'));
    const check = checkPart(started.stdout);
    assert.doesNotMatch(check[0] ?? '', /tasks and skills/);
    assert.ok(check.some((line) => /\bT1\b/.test(line)) && check.some((line) => /\bT2\b/.test(line)), check.join('\n'));
  });

  it('raises UNTRIAGED for a leader, the lead or a sub-lead, never for the owner of the task', async () => {
    const kit = await overdueTeam();
    await kit.run(['add', '--title', 'Tidy the docs', '--description', 'what and why', '--priority', 'p2', '--session', 'bravo']);
    const untriagedIn = async (session: string): Promise<string[]> => {
      const { stdout } = await kit.run(['start', '--session', session, '--all']);
      return checkPart(stdout).flatMap((line) => /^UNTRIAGED .*--class <name>\)\) (T\d+)/.exec(line)?.[1] ?? []);
    };
    assert.deepEqual(await untriagedIn('lead'), ['T1', 'T2', 'T3']);
    assert.deepEqual(await untriagedIn('alpha'), []);
    assert.deepEqual(await untriagedIn('bravo'), []);
    assert.equal((await kit.run(['promote', 'alpha', '--members', 'bravo', '--session', 'lead', '--yes'])).code, EXIT.ok);
    assert.deepEqual(await untriagedIn('alpha'), ['T3'], "bravo's own add, and T2 reads as triaged now that alpha leads bravo");
  });

  it("gives a sub-lead its group's task flags, and lets it reorder that work but not hand it out of the group (T782)", async () => {
    const kit = await overdueTeam();
    assert.equal((await kit.run(['promote', 'alpha', '--members', 'bravo', '--session', 'lead', '--yes'])).code, EXIT.ok);
    const check = checkPart((await kit.run(['start', '--session', 'alpha'])).stdout);
    assert.match(check[0] ?? '', /^CHECK [1-9]\d* flag\(s\), alpha's tasks and skills, its group's tasks \(bravo\), /);
    assert.ok(check.some((line) => /\bT1\b/.test(line)) && check.some((line) => /\bT2\b/.test(line)), check.join('\n'));
    const reordered = await kit.run(['update', 'T2', '--priority', 'p1', '--due', '2030-01-12', '--why', 'the wiki move set the new date', '--session', 'alpha']);
    assert.equal(reordered.code, EXIT.ok, reordered.stderr.join('\n'));
    const handed = await kit.run(['update', 'T2', '--owner', 'lead', '--session', 'alpha']);
    assert.notEqual(handed.code, EXIT.ok);
    assert.match([...handed.stdout, ...handed.stderr].join('\n'), /REFUSED alpha hands T2 only to itself or a session it leads \(bravo\)/);
  });

  it("says how far the checkout it runs in is behind origin's main as last fetched, only when it is (T1006)", async () => {
    const kit = await overdueTeam();
    const git = new FakeMergeGit();
    git.checkouts.set(APP, { top: APP, branch: 'feat', mainCheckout: MAIN_CHECKOUT, linked: true });
    git.heads.set(APP, 'mine');
    git.tracking.set('origin/main', 'newer');
    git.landed = ['one', 'two'];
    const behind = await kit.run(['start', '--session', 'alpha'], { mergeGit: git });
    assert.equal(behind.code, EXIT.ok, behind.stdout.join('\n'));
    assert.deepEqual(behind.stdout.slice(0, 2), ['START alpha, Thu 01-10 10:00 UTC', 'BEHIND feat is 2 commit(s) behind origin/main as last fetched: rebase before you edit']);
    assert.deepEqual(git.log, [], 'it never fetches');

    git.heads.set(APP, 'newer');
    const current = await kit.run(['start', '--session', 'alpha'], { mergeGit: git });
    assert.ok(!current.stdout.some((line) => line.startsWith('BEHIND')), current.stdout.join('\n'));
  });

  it('says in one line which replies the session owes, only when it owes any (T5797)', async () => {
    const kit = new CliHarness();
    const clock = { tracker: 'github', repo: 'acme/web', ref: 'gh:acme/web#9', kind: 'bug', owner: 'alpha', title: 'Thread 9', author: 'stranger', assignedTo: '', since: kit.clock.now() };
    await kit.files.write(join(TEAM_HOME, 'state', 'replies.json'), JSON.stringify({ v: 2, clocks: [clock] }));
    kit.clock.advance(25 * 60 * 60 * 1000);

    const owing = await kit.run(['start', '--session', 'alpha']);
    assert.equal(owing.code, EXIT.ok, owing.stderr.join('\n'));
    const lines = owing.stdout.filter((line) => line.startsWith('REPLIES OWED'));
    assert.equal(lines.length, 1, owing.stdout.join('\n'));
    assert.match(lines[0] ?? '', /^REPLIES OWED 1 \(1 past target; first due [^)]+\): gh:acme\/web#9; `teamrig replies` lists them$/);

    const clear = await kit.run(['start', '--session', 'bravo']);
    assert.ok(!clear.stdout.some((line) => line.startsWith('REPLIES OWED')), clear.stdout.join('\n'));
  });

  it("ends with the week unmeasured, not a refusal, on a host whose transcripts it cannot read (T6018)", async () => {
    const kit = await overdueTeam();
    const noTranscripts: HostSource = (given) => ({ ...SHIPPED_HOST(given), transcripts: unsupported('no transcript is kept') });
    const started = await kit.run(['start', '--session', 'alpha'], { host: noTranscripts });
    assert.equal(started.code, EXIT.ok, [...started.stdout, ...started.stderr].join('\n'));
    assert.ok(![...started.stdout, ...started.stderr].some((line) => line.startsWith('REFUSED')), started.stdout.join('\n'));
    assert.match(started.stdout[3] ?? '', /^LIST 1 task\(s\)/);
    assert.equal(started.stdout.at(-1), "Week: not measured: this host's session transcripts are not read (no transcript is kept).");
  });

  it('needs to know the caller', async () => {
    const kit = new CliHarness();
    const bare = await kit.run(['start']);
    assert.equal(bare.code, EXIT.usage);
    assert.match(bare.stderr.join('\n'), /--session \(or \$TEAMRIG_SESSION\) is required/);
  });
});
