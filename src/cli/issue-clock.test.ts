import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { parseClocks } from '../sync/clock.ts';
import { CliHarness, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { commentNode, FakeGh, ghIssue, ghPull, reviewNode } from '../testing/fake-gh.ts';
import { EXIT } from './runtime.ts';
import { WakeAsks } from '../wake/asks.ts';
import { parseAuthors } from '../sync/contributors.ts';
import { clockMarking, repoThreads } from './commands/issue-clock.ts';
import { testHostIssue } from '../testing/host-issue.ts';
import { importRules } from '../sync/map.ts';
import { testConfig } from '../testing/config.ts';
import type { IssueComment } from '../issues/issue.ts';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';

const GITHUB_TEAM: JsonRecord = { ...TEAM, github: { repos: ['acme/web'], owners: { octocat: 'bravo' } } };
const CLOCKS = join(TEAM_HOME, 'state', 'replies.json');
const OLDER_CLOCKS = join(TEAM_HOME, 'state', 'connectors', 'github', 'clocks.json');
const CONTRIBUTORS = join(TEAM_HOME, 'state', 'connectors', 'github', 'contributors.json');
const ASKS = join(TEAM_HOME, 'state', 'wake-asks');
const HOUR = 3_600_000;

/** The lines of a session's inbox the sync posted, without their date. */
function githubLines(kit: CliHarness, id: string): string[] {
  const text = kit.files.get(join(TEAM_HOME, 'state', 'inbox', `${id}.md`)) ?? '';
  return text.split('\n').flatMap((line) => {
    const at = line.indexOf(' github: ');
    return at < 0 ? [] : [line.slice(at + ' github: '.length)];
  });
}

async function sync(kit: CliHarness, gh: FakeGh): Promise<readonly string[]> {
  const result = await kit.run(['issue', 'sync', '--yes'], { gh });
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  return result.stdout;
}

describe('the response clock in issue sync (T3028)', () => {
  it("reminds an outsider's bug's owner once at 75% of 24 h, unwoken, and stops the clock once we answer", async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const opened = new Date(kit.clock.now()).toISOString();
    const bug = (comments: readonly JsonRecord[] = []): FakeGh =>
      new FakeGh().holds('acme/web', [ghIssue('acme/web', 9, { labels: ['bug'], authorAssociation: 'NONE', author: 'stranger', createdAt: opened, comments })]);

    await sync(kit, bug());
    assert.deepEqual([...parseClocks(kit.files.get(CLOCKS) ?? '').keys()], ['gh:acme/web#9']);
    const row = parseClocks(kit.files.get(CLOCKS) ?? '').get('gh:acme/web#9');
    assert.deepEqual(row && { tracker: row.tracker, author: row.author, assignedTo: row.assignedTo }, { tracker: 'github', author: 'stranger', assignedTo: '' });
    assert.deepEqual(githubLines(kit, 'lead'), [], 'no reminder before 18 h');

    kit.clock.advance(18 * HOUR);
    const out = await sync(kit, bug());
    assert.ok(out.includes('REMINDED lead: gh:acme/web#9 waits on an answer'), out.join('\n'));
    const [line] = githubLines(kit, 'lead').filter((text) => text.includes('gh:acme/web#9 (bug)'));
    assert.match(line ?? '', /^gh:acme\/web#9 \(bug\) has waited 18 h for an answer of ours, since .+; answer it in words in its thread by .+, its 24 h target, or GH-LATE goes to the lead$/);

    kit.clock.advance(HOUR);
    await sync(kit, bug());
    assert.equal(githubLines(kit, 'lead').filter((text) => text.includes('(bug)')).length, 1, 'reminded once');

    await sync(kit, bug([commentNode(new Date(kit.clock.now()).toISOString(), 'MEMBER', 'User', { login: 'octocat' })]));
    assert.equal(parseClocks(kit.files.get(CLOCKS) ?? '').size, 0, 'answered: the clock stops');
  });

  it('leaves a format 1 clock past its target with the lead at that target over every sync, its owner told nothing (#1507)', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const since = kit.clock.now() - 30 * HOUR;
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 9, { labels: ['bug'], assignees: ['octocat'], authorAssociation: 'NONE', author: 'stranger', createdAt: new Date(since).toISOString() })]);
    await kit.files.write(CLOCKS, `${JSON.stringify({ v: 1, clocks: [{ repo: 'acme/web', ref: 'gh:acme/web#9', kind: 'bug', owner: 'bravo', since }] })}\n`);
    const lead = async (): Promise<readonly string[]> => (await kit.run(['check', '--all'], { env: { TEAMRIG_SESSION: 'lead' } })).stdout.filter((line) => line.includes('GH-LATE gh:acme/web#9'));
    assert.equal((await lead()).length, 1, 'before the first sync, as format 1 had it');
    for (const hours of [0, 1, 24]) {
      kit.clock.advance(hours * HOUR);
      const out = await sync(kit, gh);
      assert.deepEqual(out.filter((line) => /^(REMINDED|TOLD) /.test(line)), [], `${hours} h on`);
      assert.deepEqual(githubLines(kit, 'bravo').filter((line) => line.includes('(bug)')), [], `${hours} h on`);
      assert.equal((await lead()).length, 1, `${hours} h on, read back from the file the last sync wrote`);
      assert.equal(parseClocks(kit.files.get(CLOCKS) ?? '').get('gh:acme/web#9')?.leadAtTarget, true, `${hours} h on`);
    }
    assert.equal(JSON.parse(kit.files.get(CLOCKS) ?? '').v, 3);
  });

  it("tells a session owner GH-LATE once at the target, unwoken, and the lead only a second window later (#1507)", async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 9, { labels: ['bug'], assignees: ['octocat'], authorAssociation: 'NONE', author: 'stranger', createdAt: new Date(kit.clock.now()).toISOString() })]);
    const leadRows = async (): Promise<readonly string[]> => (await kit.run(['check', '--all'], { env: { TEAMRIG_SESSION: 'lead' } })).stdout.filter((line) => line.includes('GH-LATE'));
    await sync(kit, gh);
    kit.clock.advance(24 * HOUR - 1);
    await sync(kit, gh);
    assert.deepEqual(githubLines(kit, 'bravo').filter((text) => text.startsWith('GH-LATE')), [], 'not before the target');

    kit.clock.advance(1);
    const out = await sync(kit, gh);
    assert.ok(out.includes('TOLD bravo: gh:acme/web#9 is past its answer target'), out.join('\n'));
    const told = githubLines(kit, 'bravo').filter((text) => text.startsWith('GH-LATE'));
    assert.equal(told.length, 1);
    assert.match(told[0] ?? '', /^GH-LATE gh:acme\/web#9 \(bug\) has waited 24 h for an answer of ours since .+, past its 24 h target: answer it in words in its thread by .+, or it goes to the lead$/);
    assert.equal(kit.files.get(join(TEAM_HOME, 'state', 'inbox', 'bravo.md'))?.includes('GH-LATE'), true);
    assert.deepEqual(await leadRows(), [], "the owner's window first");

    kit.clock.advance(HOUR);
    await sync(kit, gh);
    assert.equal(githubLines(kit, 'bravo').filter((text) => text.startsWith('GH-LATE')).length, 1, 'told once a wait');
    kit.clock.advance(23 * HOUR);
    const rows = await leadRows();
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0] ?? '', /GH-LATE gh:acme\/web#9 \(bug, bravo\) has waited 48 h .+; bravo was told at .+: have bravo answer it in its thread/);
  });

  it('refuses a clocks file a newer teamrig wrote before it writes, and leaves it as it was (#1507)', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const newer = '{"v":4,"clocks":[]}\n';
    await kit.files.write(CLOCKS, newer);
    const issue = ghIssue('acme/web', 9, { authorAssociation: 'NONE', createdAt: new Date(kit.clock.now()).toISOString() });
    const result = await kit.run(['issue', 'sync', '--yes'], { gh: new FakeGh().holds('acme/web', [issue]) });
    assert.notEqual(result.code, EXIT.ok);
    assert.match(result.stderr.join('\n'), /holds format v4 records; this version writes v3/);
    assert.equal(kit.files.get(CLOCKS), newer);
  });

  it('times an outside collaborator as an outsider: their issue starts a clock and their follow-up is no answer (T3380)', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const opened = new Date(kit.clock.now()).toISOString();
    const later = new Date(kit.clock.now() + HOUR).toISOString();
    const asked = (answer: JsonRecord): FakeGh =>
      new FakeGh().holds('acme/web', [ghIssue('acme/web', 4, { authorAssociation: 'COLLABORATOR', author: 'contrib', createdAt: opened, comments: [answer] })]);
    await sync(kit, asked(commentNode(later, 'COLLABORATOR', 'User', { login: 'contrib' })));
    assert.equal(parseClocks(kit.files.get(CLOCKS) ?? '').get('gh:acme/web#4')?.since, kit.clock.now(), 'waits since the opening post');

    await sync(kit, asked(commentNode(later, 'MEMBER', 'User', { login: 'OctoCat' })));
    assert.equal(parseClocks(kit.files.get(CLOCKS) ?? '').size, 0, 'a login of github.owners answers, whatever its case');
  });

  it('counts the repository tie as ours when github.owners names no one', async () => {
    const kit = new CliHarness({ ...TEAM, github: { repos: ['acme/web'] } });
    const issue = ghIssue('acme/web', 4, { authorAssociation: 'COLLABORATOR', author: 'contrib', createdAt: new Date(kit.clock.now()).toISOString() });
    await sync(kit, new FakeGh().holds('acme/web', [issue]));
    assert.equal(parseClocks(kit.files.get(CLOCKS) ?? '').size, 0);
  });

  it("times an outside comment on a thread we hold as a comment, owned by the holding task's owner", async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const said = new Date(kit.clock.now()).toISOString();
    await sync(kit, new FakeGh().holds('acme/web', [ghIssue('acme/web', 3, { assignees: ['octocat'], comments: [commentNode(said, 'NONE')] })]));
    const clock = parseClocks(kit.files.get(CLOCKS) ?? '').get('gh:acme/web#3');
    assert.deepEqual(clock && { kind: clock.kind, owner: clock.owner, since: clock.since }, { kind: 'comment', owner: 'bravo', since: kit.clock.now() });
  });

  it("times an outsider's pull request as a pull thread of the watcher, reminds at 18 h and is GH-LATE at 24 h (#1351)", async () => {
    // Its author is an active contributor by this very pull request (T5798): the faster clock is off here, so the pull target is what is timed.
    const kit = new CliHarness({ ...GITHUB_TEAM, replies: { activeTargetHours: 24 } });
    const opened = new Date(kit.clock.now()).toISOString();
    const gh = new FakeGh().holds('acme/web', []).holdsPulls('acme/web', [ghPull('acme/web', 12, { authorAssociation: 'CONTRIBUTOR', author: 'stranger', head: 'patch-1', fork: true, createdAt: opened, updatedAt: opened })]);
    await sync(kit, gh);
    const clock = parseClocks(kit.files.get(CLOCKS) ?? '').get('gh:acme/web#12');
    assert.deepEqual(clock && { kind: clock.kind, owner: clock.owner, since: clock.since }, { kind: 'pull', owner: 'lead', since: kit.clock.now() });

    kit.clock.advance(18 * HOUR);
    assert.ok((await sync(kit, gh)).includes('REMINDED lead: gh:acme/web#12 waits on an answer'));
    kit.clock.advance(6 * HOUR);
    const check = await kit.run(['check', '--all'], { env: { TEAMRIG_SESSION: 'lead' } });
    assert.ok(
      check.stdout.some((line) => line.includes('GH-LATE gh:acme/web#12 (pull, lead) has waited 24 h')),
      check.stdout.join('\n'),
    );
  });

  it('stops a pull request clock at our comment or review; a bot neither starts nor stops it', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const at = (hours: number): string => new Date(kit.clock.now() + hours * HOUR).toISOString();
    const pull = (spec: { readonly comments?: readonly JsonRecord[]; readonly reviews?: readonly JsonRecord[] }): FakeGh =>
      new FakeGh().holds('acme/web', []).holdsPulls('acme/web', [ghPull('acme/web', 12, { authorAssociation: 'NONE', author: 'stranger', createdAt: at(0), updatedAt: at(0), ...spec })]);
    const running = (): readonly string[] => [...parseClocks(kit.files.get(CLOCKS) ?? '').keys()];

    await sync(kit, pull({ comments: [commentNode(at(0), 'MEMBER', 'Bot')], reviews: [reviewNode(at(0), 'NONE', 'Bot')] }));
    assert.deepEqual(running(), ['gh:acme/web#12'], "a bot's post is no answer of ours");
    await sync(kit, pull({ reviews: [reviewNode(at(0), 'MEMBER', 'User', 'octocat')] }));
    assert.deepEqual(running(), [], 'our review answers it');
    await sync(kit, pull({ reviews: [reviewNode(null, 'MEMBER', 'User', 'octocat')] }));
    assert.deepEqual(running(), ['gh:acme/web#12'], 'a review still pending answers nothing');
    await sync(kit, pull({ comments: [commentNode(at(0), 'OWNER')] }));
    assert.deepEqual(running(), [], 'our comment answers it');
    await sync(kit, new FakeGh().holds('acme/web', []).holdsPulls('acme/web', [ghPull('acme/web', 13, { authorAssociation: 'NONE', author: 'stranger', comments: [commentNode(at(0), 'NONE', 'Bot')] }), ghPull('acme/web', 14, { authorAssociation: 'NONE', authorKind: 'Bot', state: 'CLOSED' })]));
    assert.deepEqual(running(), ['gh:acme/web#13'], 'an open one waits from its opening; a closed one keeps no clock');
  });

  it("times a collaborator's pull request as an outsider's: it starts a clock and their own follow-up is no answer (#1366)", async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const at = (hours: number): string => new Date(kit.clock.now() + hours * HOUR).toISOString();
    const pull = (comments: readonly JsonRecord[]): FakeGh =>
      new FakeGh().holds('acme/web', []).holdsPulls('acme/web', [ghPull('acme/web', 12, { authorAssociation: 'COLLABORATOR', author: 'contrib', createdAt: at(0), updatedAt: at(0), comments })]);
    const running = (): readonly string[] => [...parseClocks(kit.files.get(CLOCKS) ?? '').keys()];

    await sync(kit, pull([]));
    assert.deepEqual(running(), ['gh:acme/web#12'], 'a collaborator outside github.owners waits on us');
    await sync(kit, pull([commentNode(at(1), 'COLLABORATOR', 'User', { login: 'contrib' })]));
    assert.deepEqual(running(), ['gh:acme/web#12'], 'their follow-up is no answer');
    await sync(kit, pull([commentNode(at(2), 'MEMBER', 'User', { login: 'octocat' })]));
    assert.deepEqual(running(), [], 'a login of github.owners answers it');
  });

  it('keeps no clock on a draft pull request; its wait starts once it is marked ready (#1366)', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const opened = new Date(kit.clock.now()).toISOString();
    const pull = (draft: boolean): FakeGh =>
      new FakeGh().holds('acme/web', []).holdsPulls('acme/web', [ghPull('acme/web', 12, { authorAssociation: 'NONE', author: 'stranger', createdAt: opened, updatedAt: opened, isDraft: draft })]);
    const running = (): readonly string[] => [...parseClocks(kit.files.get(CLOCKS) ?? '').keys()];

    await sync(kit, pull(true));
    assert.deepEqual(running(), [], 'a draft asks nobody to look yet');
    kit.clock.advance(30 * HOUR);
    await sync(kit, pull(true));
    assert.deepEqual(running(), [], 'still a draft past its target: no clock');
    await sync(kit, pull(false));
    assert.deepEqual(running(), ['gh:acme/web#12'], 'marked ready: it waits on us');
  });

  it("keeps a repository's clocks when its pull requests could not be read", async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const issue = ghIssue('acme/web', 9, { authorAssociation: 'NONE', createdAt: new Date(kit.clock.now()).toISOString() });
    await sync(kit, new FakeGh().holds('acme/web', [issue]).holdsPulls('acme/web', [ghPull('acme/web', 12, { authorAssociation: 'NONE', author: 'stranger' })]));
    const failed = await kit.run(['issue', 'sync', '--yes'], { gh: new FakeGh().holds('acme/web', []).failsPulls('acme/web', { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'HTTP 502\n' }) });
    assert.equal(failed.code, EXIT.failed);
    assert.deepEqual([...parseClocks(kit.files.get(CLOCKS) ?? '').keys()].sort(), ['gh:acme/web#12', 'gh:acme/web#9']);
  });

  it("keeps every clock of an older teamrig's format 1 file, and writes the replies file in its format, 3 since #1507", async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const since = kit.clock.now();
    kit.clock.advance(18 * HOUR);
    await kit.files.write(OLDER_CLOCKS, JSON.stringify({ v: 1, clocks: [{ repo: 'acme/web', ref: 'gh:acme/web#9', kind: 'bug', owner: 'lead', since, remindedAt: since + HOUR }] }));
    const issue = ghIssue('acme/web', 9, { labels: ['bug'], authorAssociation: 'NONE', author: 'stranger', createdAt: new Date(since).toISOString() });
    const out = await sync(kit, new FakeGh().holds('acme/web', [issue]));
    assert.deepEqual(out.filter((line) => line.startsWith('REMINDED')), [], 'its reminder was kept, so it is not reminded again');
    const text = kit.files.get(CLOCKS) ?? '';
    assert.match(text, /"v":3/);
    const row = parseClocks(text).get('gh:acme/web#9');
    assert.deepEqual(row && { since: row.since, remindedAt: row.remindedAt, tracker: row.tracker, author: row.author }, { since, remindedAt: since + HOUR, tracker: 'github', author: 'stranger' });
  });

  it('reminds the session a wait is assigned to, not the routed owner (T5797)', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const since = kit.clock.now();
    await kit.files.write(CLOCKS, JSON.stringify({ v: 2, clocks: [{ tracker: 'github', repo: 'acme/web', ref: 'gh:acme/web#9', kind: 'bug', owner: 'lead', title: 'Crash', author: 'stranger', assignedTo: 'bravo', since }] }));
    kit.clock.advance(18 * HOUR);
    const issue = ghIssue('acme/web', 9, { labels: ['bug'], authorAssociation: 'NONE', author: 'stranger', createdAt: new Date(since).toISOString() });
    const out = await sync(kit, new FakeGh().holds('acme/web', [issue]));
    assert.deepEqual(out.filter((line) => line.startsWith('REMINDED')), ['REMINDED bravo: gh:acme/web#9 waits on an answer']);
    assert.equal(githubLines(kit, 'bravo').filter((text) => text.includes('gh:acme/web#9 (bug)')).length, 1);
    assert.deepEqual(githubLines(kit, 'lead').filter((text) => text.includes('gh:acme/web#9')), []);
  });

  it('tells the session a wait is assigned to GH-LATE at the target, not the routed owner, and the lead only after its window (#1507)', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const since = kit.clock.now();
    const row = { tracker: 'github', repo: 'acme/web', ref: 'gh:acme/web#9', kind: 'bug', owner: 'lead', title: 'Crash', author: 'stranger', contributor: false, assignedTo: 'bravo', since };
    await kit.files.write(CLOCKS, JSON.stringify({ v: 3, clocks: [row] }));
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 9, { labels: ['bug'], authorAssociation: 'NONE', author: 'stranger', createdAt: new Date(since).toISOString() })]);
    const leadRows = async (): Promise<readonly string[]> => (await kit.run(['check', '--all'], { env: { TEAMRIG_SESSION: 'lead' } })).stdout.filter((line) => line.includes('GH-LATE'));
    kit.clock.advance(24 * HOUR);
    const out = await sync(kit, gh);
    assert.ok(out.includes('TOLD bravo: gh:acme/web#9 is past its answer target'), out.join('\n'));
    assert.equal(githubLines(kit, 'bravo').filter((text) => text.startsWith('GH-LATE gh:acme/web#9 (bug)')).length, 1);
    assert.deepEqual(githubLines(kit, 'lead').filter((text) => text.includes('gh:acme/web#9')), []);
    assert.deepEqual(await leadRows(), [], "the assigned session's window first");
    kit.clock.advance(24 * HOUR);
    const rows = await leadRows();
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0] ?? '', /GH-LATE gh:acme\/web#9 \(bug, bravo\) has waited 48 h .+; bravo was told at .+: have bravo answer it in its thread/);
  });

  it('keeps no clock on a preview, nor for a repository it could not read', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const issue = ghIssue('acme/web', 9, { authorAssociation: 'NONE', createdAt: new Date(kit.clock.now()).toISOString() });
    assert.equal((await kit.run(['issue', 'sync'], { gh: new FakeGh().holds('acme/web', [issue]) })).code, EXIT.ok);
    assert.equal(kit.files.get(CLOCKS), undefined);
    await sync(kit, new FakeGh().holds('acme/web', [issue]));
    const failed = await kit.run(['issue', 'sync', '--yes'], { gh: new FakeGh().answers('acme/web', { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'HTTP 502\n' }) });
    assert.equal(failed.code, EXIT.failed);
    assert.deepEqual([...parseClocks(kit.files.get(CLOCKS) ?? '').keys()], ['gh:acme/web#9'], 'a failed read keeps its clocks');
  });

  it('reminds an owner of 50 outside issues in one line with their count, not one line each (#1475)', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const opened = new Date(kit.clock.now()).toISOString();
    const issues = Array.from({ length: 50 }, (_, index) => ghIssue('acme/web', index + 1, { labels: ['bug'], authorAssociation: 'NONE', author: 'stranger', createdAt: opened }));
    const gh = (): FakeGh => new FakeGh().holds('acme/web', issues);
    await sync(kit, gh());
    assert.equal(parseClocks(kit.files.get(CLOCKS) ?? '').size, 50);
    kit.clock.advance(18 * HOUR);
    const out = await sync(kit, gh());
    assert.deepEqual(out.filter((line) => line.startsWith('REMINDED')), ['REMINDED lead: 50 threads wait on an answer']);
    const lines = githubLines(kit, 'lead');
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.match(lines[0] ?? '', /^50 threads wait for an answer of ours: gh:acme\/web#1 \(bug, by .+\), gh:acme\/web#2 \(bug, by .+\), gh:acme\/web#3 \(bug, by .+\) and 47 more; /);
    await sync(kit, gh());
    assert.equal(githubLines(kit, 'lead').length, 1, 'reminded once');
  });
});

describe('the active contributor clock in issue sync (T5798)', () => {
  const askTexts = async (kit: CliHarness, id: string): Promise<readonly string[]> => (await new WakeAsks(kit.files, ASKS).read(id)).flatMap(({ ask }) => (ask === undefined ? [] : [ask.text]));

  it("records an outside pull request's author and times their new issue on 6 h, woken once at 4.5 h", async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const opened = new Date(kit.clock.now()).toISOString();
    const pull = ghPull('acme/web', 12, { state: 'MERGED', authorAssociation: 'CONTRIBUTOR', author: 'Ada', head: 'patch-1', fork: true, createdAt: opened, updatedAt: opened });
    const gh = (): FakeGh => new FakeGh().holds('acme/web', [ghIssue('acme/web', 9, { labels: ['bug'], authorAssociation: 'CONTRIBUTOR', author: 'ada', createdAt: opened })]).holdsPulls('acme/web', [pull]);
    await sync(kit, gh());
    assert.deepEqual([...parseAuthors(kit.files.get(CONTRIBUTORS) ?? '')], [['ada', kit.clock.now()]]);
    assert.equal(parseClocks(kit.files.get(CLOCKS) ?? '').get('gh:acme/web#9')?.contributor, true);

    kit.clock.advance(4.5 * HOUR);
    const out = await sync(kit, gh());
    assert.ok(out.includes('REMINDED lead (wakes): gh:acme/web#9 waits on an answer'), out.join('\n'));
    assert.match(githubLines(kit, 'lead').join('\n'), /gh:acme\/web#9 \(bug, active contributor\) has waited 4 h .+ its 6 h target/);
    assert.equal((await askTexts(kit, 'lead')).length, 1, 'one wake ask');
    await sync(kit, gh());
    assert.equal((await askTexts(kit, 'lead')).length, 1, 'woken once per wait');
  });

  it('keeps an unknown outsider on the kind target, unwoken, and times a listed contributor with no pull request as active', async () => {
    const kit = new CliHarness({ ...GITHUB_TEAM, replies: { contributors: ['grace'] } });
    const opened = new Date(kit.clock.now()).toISOString();
    const issues = [ghIssue('acme/web', 9, { labels: ['bug'], authorAssociation: 'NONE', author: 'stranger', createdAt: opened }), ghIssue('acme/web', 10, { labels: ['bug'], authorAssociation: 'NONE', author: 'Grace', createdAt: opened })];
    await sync(kit, new FakeGh().holds('acme/web', issues));
    kit.clock.advance(4.5 * HOUR);
    const out = await sync(kit, new FakeGh().holds('acme/web', issues));
    assert.deepEqual(out.filter((line) => line.startsWith('REMINDED')), ['REMINDED lead (wakes): gh:acme/web#10 waits on an answer']);
    kit.clock.advance(13.5 * HOUR);
    const later = await sync(kit, new FakeGh().holds('acme/web', issues));
    assert.deepEqual(later.filter((line) => line.startsWith('REMINDED')), ['REMINDED lead: gh:acme/web#9 waits on an answer'], 'the unknown outsider at 18 h, unwoken');
    assert.equal((await askTexts(kit, 'lead')).length, 1);
  });
});

describe('clockMarking (T5796)', () => {
  const post = (login: string, authorAssociation: string): IssueComment => ({ at: '2030-01-08T10:00:00.000Z', login, authorAssociation, authorKind: 'User' });

  it("reads each post by the tracker's own marking, with the team's logins bound", () => {
    const marking = clockMarking(new FakeIssueHost(), new Set(['octocat']));
    assert.equal(marking.kind, 'marks');
    if (marking.kind === 'marks') {
      assert.equal(marking.mark(post('octocat', 'MEMBER')), 'ours');
      assert.equal(marking.mark(post('stranger', 'NONE')), 'theirs');
    }
  });

  it("times nothing on a tracker that cannot tell the team's posts from others', and says so by its name", () => {
    assert.deepEqual(clockMarking(new FakeIssueHost().withoutClocks(), new Set(['octocat'])), {
      kind: 'off',
      line: "OFF response clock: the test host cannot tell the team's posts from others', so no thread's wait is timed",
    });
  });
});

describe('repoThreads (T5799)', () => {
  it('makes no thread of an issue the ref namer cannot name, and names the rest by it', () => {
    const opened = '2030-01-01T00:00:00Z';
    const issues = [testHostIssue(1, { repo: 'acme/eng', createdAt: opened }), testHostIssue(2, { repo: 'acme/eng', createdAt: opened })];
    const threads = repoThreads('jira', issues, [], importRules(testConfig()), () => 'theirs', (issue) => (issue.number === 1 ? 'jira:ENG-1' : undefined));
    assert.deepEqual(threads.map((thread) => [thread.tracker, thread.ref]), [['jira', 'jira:ENG-1']]);
  });
});
