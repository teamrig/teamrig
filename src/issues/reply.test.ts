import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FAKE_VIEWER, FakeIssueHost } from '../testing/fake-issue-host.ts';
import { outsideText } from '../outside-text/outside-text.ts';
import type { PostGate } from '../outside-text/post-gate.ts';
import { openPostGate } from '../testing/open-post-gate.ts';
import { trackerOnly } from '../testing/split-hosts.ts';
import { testTask } from '../testing/task.ts';
import { checkReply, closesIssue, commentNaming, followupBody, sendReply, type ReplyWrite } from './reply.ts';
import { sessionLogins } from './status-push.ts';

const TARGET = { repo: 'acme/web', number: 922 };
const LOGINS = sessionLogins({ octocat: 'bravo' });

/** A reply as a test gives it: one that set no status, unless it says so. */
type TestReply = Omit<ReplyWrite, 'setsStatus'> & Partial<Pick<ReplyWrite, 'setsStatus'>>;

/** Runs the reads, then the send, as `issue reply` does once the register is set; the lines said, and the end. */
async function reply(host: FakeIssueHost, given: TestReply, status: 'open' | 'verifying' | 'done' | 'dropped' = 'verifying', gate: PostGate = openPostGate()): Promise<{ lines: string[]; ok: boolean }> {
  const write: ReplyWrite = { setsStatus: false, ...given };
  const lines: string[] = [];
  const say = (line: string): void => {
    lines.push(line);
  };
  const check = await checkReply(host, write, say);
  if (check.kind === 'refused') {
    lines.push(`REFUSED ${check.reason}`);
    return { lines, ok: false };
  }
  const task = testTask({ id: 'T5', owner: 'bravo', status, ref: 'gh:acme/web#922' });
  return { lines, ok: await sendReply(host, gate, write, check.reads, task, LOGINS, say) };
}

describe('issue reply (T3169)', () => {
  it('on #922 sets the state the words name before the words: status, the answering pull request linked and labelled, the follow-up, then the comment', async () => {
    const host = new FakeIssueHost()
      .hasLabels('status:in review')
      .holdsThread(922, { labels: ['bug', 'area:github', 'status:open'] })
      .holdsThread(1272, { pull: true, body: 'Adds the reply.' });
    const body = 'Answered by #1272; this closes when it lands, and the rest goes to its own issue.';
    const { lines, ok } = await reply(host, { target: TARGET, body, pull: 1272, followup: { title: 'The rest of the reply', body: followupBody('What is left.', TARGET) }, assign: [] });
    assert.ok(ok, lines.join('\n'));
    assert.deepEqual(lines, [
      'ACCESS acme: writes as the test',
      'SET acme/web#922 T5 verifying: add status:in review, take off status:open, assign octocat',
      'LINKED acme/web#1272: its body now closes #922',
      'LABELED acme/web#1272: "bug", "area:github"',
      'OPENED acme/web#1: the follow-up of acme/web#922',
      'COMMENTED acme/web#922',
    ]);
    assert.deepEqual(
      host.calls.map((call) => call.kind),
      ['label-add', 'label-remove', 'assign', 'body', 'label-add', 'open', 'comment'],
    );
    const last = host.calls.at(-1);
    assert.ok(last?.kind === 'comment' && last.body === `${body}\n\nFollow-up: #1`);
    const edit = host.calls.find((call) => call.kind === 'body');
    assert.ok(edit?.kind === 'body' && edit.body === 'Adds the reply.\n\nCloses #922');
    const opened = host.calls.find((call) => call.kind === 'open');
    assert.ok(opened?.kind === 'open' && opened.draft.body === 'What is left.\n\nSplit from #922.');
  });

  it('assigns the login the sync runs as when the session login may not be assigned, as the repository push does (T4581)', async () => {
    const host = new FakeIssueHost().hasLabels('status:in review').holdsThread(922, { labels: ['status:open'] }).cannotAssign('octocat');
    const { lines, ok } = await reply(host, { target: TARGET, body: 'On it.', assign: [] });
    assert.ok(ok, lines.join('\n'));
    assert.ok(lines.some((line) => line.startsWith('UNASSIGNED acme/web: octocat may not be assigned there')), lines.join('\n'));
    assert.ok(lines.includes(`SET acme/web#922 T5 verifying: add status:in review, take off status:open, assign ${FAKE_VIEWER}`), lines.join('\n'));
    assert.equal(host.viewerReads, 1);
  });

  it('posts no comment when a state write fails, saying what was already done', async () => {
    const host = new FakeIssueHost().hasLabels('status:in review').holdsThread(1272, { pull: true }).failsBody('HTTP 403');
    const { lines, ok } = await reply(host, { target: TARGET, body: 'Answered by #1272.', pull: 1272, assign: [] });
    assert.equal(ok, false);
    assert.equal(lines.at(-1), 'FAILED acme/web#922: HTTP 403; it already shows verifying; the comment was not posted');
    assert.ok(!host.calls.some((call) => call.kind === 'comment'));
  });

  it('replies on a labelled pull request with no status of its own: no task, no status write, the comment', async () => {
    const host = new FakeIssueHost().holdsThread(922, { pull: true, labels: ['bug'] });
    const lines: string[] = [];
    const write: ReplyWrite = { target: TARGET, body: 'Thanks, landing it.', setsStatus: false, assign: [] };
    const check = await checkReply(host, write, (line) => lines.push(line));
    assert.ok(check.kind === 'read');
    assert.ok(await sendReply(host, openPostGate(), write, check.reads, undefined, LOGINS, (line) => lines.push(line)));
    assert.deepEqual(host.calls.map((call) => call.kind), ['comment']);
  });

  it('refuses, writing nothing, a bare pull request, --pr on a pull request, an issue as --pr, a closed --pr, an unassignable login and an unread issue', async () => {
    const cases: Array<[FakeIssueHost, Partial<ReplyWrite>, RegExp]> = [
      [new FakeIssueHost().holdsThread(922, { pull: true }), {}, /acme\/web#922 has no labels: label it first/u],
      [new FakeIssueHost().holdsThread(922, { pull: true, labels: ['bug'] }), { pull: 5 }, /acme\/web#922 is a pull request: --pr names/u],
      [new FakeIssueHost(), { pull: 5 }, /acme\/web#5 is an issue, not a pull request/u],
      [new FakeIssueHost().holdsThread(5, { pull: true, state: 'closed' }), { pull: 5 }, /acme\/web#5 is closed/u],
      [new FakeIssueHost().cannotAssign('ghost'), { assign: ['ghost'] }, /ghost may not be assigned in acme\/web/u],
      [new FakeIssueHost().readsThread({ kind: 'missing' }), {}, /acme\/web#922 is no issue or pull request the access can see/u],
      [new FakeIssueHost().readsThread({ kind: 'failed', reason: 'HTTP 502' }), {}, /HTTP 502/u],
    ];
    for (const [host, write, error] of cases) {
      const { lines, ok } = await reply(host, { target: TARGET, body: 'x', assign: [], ...write });
      assert.equal(ok, false);
      assert.match(lines.at(-1) ?? '', error);
      assert.deepEqual(host.calls, []);
    }
  });

  it('assigns each login not yet on the issue, as the host spells it, and adds no closing line a pull request already has', async () => {
    const host = new FakeIssueHost()
      .spells('MonaLisa')
      .holdsThread(922, { labels: ['status:in review'], assignees: ['octocat'] })
      .holdsThread(7, { pull: true, body: 'Fixes: acme/web#922', labels: [] });
    const { lines, ok } = await reply(host, { target: TARGET, body: 'Yours, thanks.', pull: 7, assign: ['monalisa', 'octocat'] });
    assert.ok(ok, lines.join('\n'));
    assert.deepEqual(host.calls.map((call) => call.kind), ['assign', 'comment']);
    assert.ok(host.calls[0]?.kind === 'assign' && host.calls[0].logins.join() === 'MonaLisa');
  });

  it('shows an open task in review once --pr names the pull request closing its issue, as the repository push does (T3171)', async () => {
    const host = new FakeIssueHost().hasLabels('status:in review').holdsThread(922, { labels: ['status:claimed'], assignees: ['octocat'] }).holdsThread(7, { pull: true, body: 'Fixes #922', labels: [] });
    const { lines, ok } = await reply(host, { target: TARGET, body: 'Fixed by #7.', pull: 7, assign: [] }, 'open');
    assert.ok(ok, lines.join('\n'));
    assert.ok(lines.includes('SET acme/web#922 T5 open: add status:in review, take off status:claimed'), lines.join('\n'));
    const bare = new FakeIssueHost().holdsThread(922, { labels: ['status:claimed'], assignees: ['octocat'] });
    const without = await reply(bare, { target: TARGET, body: 'On it.', assign: [] }, 'open');
    assert.ok(without.ok, without.lines.join('\n'));
    assert.deepEqual(bare.calls.map((call) => call.kind), ['comment'], 'without --pr no pull request is read, so the status stays');
  });

  it('refuses a reply on a closed issue whose task is still active, posting nothing', async () => {
    const host = new FakeIssueHost().holdsThread(922, { state: 'closed' });
    const { lines, ok } = await reply(host, { target: TARGET, body: 'x', assign: [] });
    assert.equal(ok, false);
    assert.equal(lines.at(-1), 'FAILED acme/web#922: acme/web#922 is closed while T5 is verifying: reopen it, or end the task, before replying; the comment was not posted');
    assert.deepEqual(host.calls, []);
  });

  it('leaves the issue of a finished task open when the reply gave no status, saying so, and still assigns and comments (T5155)', async () => {
    for (const status of ['done', 'dropped'] as const) {
      const host = new FakeIssueHost().holdsThread(922, { labels: ['bug', 'status:in review'], assignees: ['octocat'] });
      const { lines, ok } = await reply(host, { target: TARGET, body: 'Yes, that works too.', assign: ['monalisa'] }, status);
      assert.ok(ok, lines.join('\n'));
      assert.deepEqual(host.calls.map((call) => call.kind), ['assign', 'comment'], status);
      const kept = lines.filter((line) => line.startsWith('KEPT '));
      assert.equal(kept.length, 1, lines.join('\n'));
      assert.ok(kept[0]?.startsWith(`KEPT acme/web#922 open: T5 holding it is ${status}, and the reply gave no --status;`), kept[0]);
    }
  });

  it('closes the issue of a finished task when the reply gave the status, before the comment (T5155)', async () => {
    for (const status of ['done', 'dropped'] as const) {
      const host = new FakeIssueHost().holdsThread(922, { labels: ['bug'], assignees: ['octocat'] });
      const { lines, ok } = await reply(host, { target: TARGET, body: 'Released.', setsStatus: true, assign: [] }, status);
      assert.ok(ok, lines.join('\n'));
      const kinds = host.calls.map((call) => call.kind);
      assert.ok(kinds.includes('close'), kinds.join());
      assert.equal(kinds.at(-1), 'comment');
      assert.ok(!lines.some((line) => line.startsWith('KEPT ')), lines.join('\n'));
    }
  });

  it("says nothing of a close on a finished task's issue that no push closes: a design issue, one an outside login holds, one closed already (T5155)", async () => {
    const threads = [{ labels: ['design'], assignees: ['octocat'] }, { labels: ['bug'], assignees: ['outsider'] }, { labels: ['bug'], state: 'closed' }] as const;
    for (const thread of threads) {
      const host = new FakeIssueHost().holdsThread(922, thread);
      const { lines, ok } = await reply(host, { target: TARGET, body: 'Thanks.', assign: [] }, 'done');
      assert.ok(ok, lines.join('\n'));
      assert.ok(!host.calls.some((call) => call.kind === 'close'));
      assert.ok(!lines.some((line) => line.startsWith('KEPT ')), lines.join('\n'));
    }
  });

  it('reads and sends with a tracker that is no code host (T4619)', async () => {
    const host = new FakeIssueHost().hasLabels('status:in review').holdsThread(922, { labels: ['status:open'] }).holdsThread(7, { pull: true, body: 'Adds it.', labels: [] });
    const tracker = trackerOnly(host);
    const write: ReplyWrite = { target: TARGET, body: 'On it.', setsStatus: false, pull: 7, followup: { title: 'The rest', body: followupBody('', TARGET) }, assign: [] };
    const lines: string[] = [];
    const say = (line: string): void => {
      lines.push(line);
    };
    const check = await checkReply(tracker, write, say);
    assert.ok(check.kind === 'read', lines.join('\n'));
    const task = testTask({ id: 'T5', owner: 'bravo', status: 'verifying', ref: 'gh:acme/web#922' });
    assert.ok(await sendReply(tracker, openPostGate(), write, check.reads, task, LOGINS, say), lines.join('\n'));
    assert.deepEqual(
      host.calls.map((call) => call.kind),
      ['label-add', 'label-remove', 'assign', 'body', 'open', 'comment'],
    );
  });

  it('plans its status label under the name the tracker holds it by, so an issue showing it under that name gets no label write (T4754)', async () => {
    const hyphens = (label: string): string => label.replace(/\s+/gu, '-');
    const shown = new FakeIssueHost().namesLabels(hyphens).holdsThread(922, { labels: ['status:in-review'], assignees: ['octocat'] });
    const kept = await reply(shown, { target: TARGET, body: 'On it.', assign: [] });
    assert.ok(kept.ok, kept.lines.join('\n'));
    assert.deepEqual(
      shown.calls.map((call) => call.kind),
      ['comment'],
    );
    const stale = new FakeIssueHost().namesLabels(hyphens).hasLabels('status:in-review').holdsThread(922, { labels: ['status:open'], assignees: ['octocat'] });
    const moved = await reply(stale, { target: TARGET, body: 'On it.', assign: [] });
    assert.ok(moved.ok, moved.lines.join('\n'));
    const added = stale.calls.find((call) => call.kind === 'label-add');
    assert.ok(added?.kind === 'label-add');
    assert.deepEqual(added.labels, ['status:in-review']);
  });
});

describe('what a reply posts, whole (T7902)', () => {
  const answered = (body: string): FakeIssueHost => new FakeIssueHost().hasLabels('status:in review').holdsThread(1272, { pull: true, body });
  const REPLY: ReplyWrite = { target: TARGET, body: 'Answered by #1272.', setsStatus: false, pull: 1272, assign: [] };

  it('posts no comment the follow-up line makes a refused one, and says the follow-up is open', async () => {
    const host = new FakeIssueHost().hasLabels('status:in review');
    const gate = openPostGate({ secretPatterns: ['rest\\s+Follow-up: #1'] });
    const { lines, ok } = await reply(host, { target: TARGET, body: 'See the rest', followup: { title: 'The rest', body: followupBody('', TARGET) }, assign: [] }, 'verifying', gate);
    assert.equal(ok, false);
    assert.match(lines.at(-1) ?? '', /^FAILED acme\/web#922: the comment looks like it holds a secret.*; it already .*opened the follow-up #1; the comment was not posted$/u);
    assert.ok(!host.calls.some((call) => call.kind === 'comment'));
  });

  it("writes nothing at all when the gate refuses the follow-up's title or its body", async () => {
    const followup = { title: 'The leftover part', body: followupBody('The remainder waits.', TARGET) };
    for (const [word, part] of [['leftover', 'title'], ['remainder', 'body']] as const) {
      const host = new FakeIssueHost().hasLabels('status:in review');
      const { lines, ok } = await reply(host, { target: TARGET, body: 'See the rest.', followup, assign: [] }, 'verifying', openPostGate({ ownerWords: [word] }));
      assert.equal(ok, false);
      assert.deepEqual(host.calls, []);
      const failures = lines.filter((line) => line.startsWith('FAILED'));
      assert.equal(failures.length, 1);
      assert.ok(failures[0]?.startsWith(`FAILED acme/web#922: the follow-up's ${part} `), failures[0]);
    }
  });

  it('writes no closing line the gate refuses', async () => {
    const host = answered('Adds it.');
    const { lines, ok } = await reply(host, REPLY, 'verifying', openPostGate({ secretPatterns: ['closes #922'] }));
    assert.equal(ok, false);
    assert.match(lines.at(-1) ?? '', /: the closing line looks like it holds a secret/u);
    assert.ok(!host.calls.some((call) => call.kind === 'body' || call.kind === 'comment'));
  });

  it("puts an outsider's body back as it was, whatever it holds, with our line alone after it", async () => {
    const body = `Ask ${['jane', 'corp-mail.test'].join('@')} on our side, see T12.`;
    const host = answered(body);
    const { lines, ok } = await reply(host, REPLY);
    assert.ok(ok, lines.join('\n'));
    const edit = host.calls.find((call) => call.kind === 'body');
    assert.ok(edit?.kind === 'body');
    assert.equal(edit.body, `${body}\n\nCloses #922`);
  });

  it('leaves a body someone edited since it was read, so the edit is not undone', async () => {
    const host = answered('Adds it.').changesAfterRead(1272, { body: 'Adds it, and its docs.' });
    const { lines, ok } = await reply(host, REPLY);
    assert.equal(ok, false);
    assert.match(lines.at(-1) ?? '', /: the body of acme\/web#1272 changed since it was read: run teamrig issue read acme\/web#1272, then reply again; it already /u);
    assert.ok(!host.calls.some((call) => call.kind === 'body' || call.kind === 'comment'));
  });

  it('writes a body back only to the pull request it was read from', async () => {
    const host = answered('Adds it.').holdsThread(1273, { pull: true, body: 'Another.' });
    const check = await checkReply(host, REPLY, () => undefined);
    assert.ok(check.kind === 'read');
    const lines: string[] = [];
    const task = testTask({ id: 'T5', owner: 'bravo', status: 'verifying', ref: 'gh:acme/web#922' });
    assert.equal(await sendReply(host, openPostGate(), { ...REPLY, pull: 1273 }, check.reads, task, LOGINS, (line) => lines.push(line)), false);
    assert.match(lines.at(-1) ?? '', /: acme\/web#1272 was read, not acme\/web#1273, so nothing is written back to either/u);
    assert.ok(!host.calls.some((call) => call.kind === 'body' || call.kind === 'comment'));
  });

  it('joins a follow-up to its issue and a comment to its follow-up, a follow-up with no text of its own too', () => {
    assert.equal(followupBody('What is left.', TARGET), 'What is left.\n\nSplit from #922.');
    assert.equal(followupBody('', TARGET), 'Split from #922.');
    assert.equal(commentNaming('Done.\n', 7), 'Done.\n\nFollow-up: #7');
  });
});

describe('closesIssue (T3169)', () => {
  it('reads each closing keyword form GitHub does, and no other number or word', () => {
    for (const body of ['Closes #922', 'fixes: #922', 'Resolved acme/web#922.', 'fix https://github.com/acme/web/issues/922', 'x\nCLOSE #922']) {
      assert.ok(closesIssue(outsideText(body), TARGET), body);
    }
    for (const body of ['Closes #9220', 'Refs #922', 'closes #92', 'Closes other/web#922', 'Disclosed #922']) {
      assert.ok(!closesIssue(outsideText(body), TARGET), body);
    }
  });

  it('reads a repository name with a dot as written, the dot matching only a dot', () => {
    const dotted = { repo: 'acme/web.site', number: 922 };
    assert.ok(closesIssue(outsideText('Closes acme/web.site#922'), dotted));
    assert.ok(!closesIssue(outsideText('Closes acme/webXsite#922'), dotted));
    assert.ok(!closesIssue(outsideText('fix https://github.com/acme/webXsite/issues/922'), dotted));
  });
});
