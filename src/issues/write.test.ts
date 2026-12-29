import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FAKE_VIEWER, FakeIssueHost } from '../testing/fake-issue-host.ts';
import { openPostGate, postOf } from '../testing/open-post-gate.ts';
import { codeHostOnly, trackerOnly } from '../testing/split-hosts.ts';
import type { CommentEditable, Comments, IssueStore } from './host.ts';
import { areaLabelSpec } from './managed-labels.ts';
import { editIssueBody, editPostedComment, labelIssue, type CommentEditEnd, reopenIssue, transferIssue, writeIssue, type IssueWrite, type LabelWrite, type TransferEnd } from './write.ts';

const TARGET = { repo: 'acme/web', number: 7 };
const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);

/** A write as a spec gives it: its comment is the plain text, which `run` passes through the gate. */
type GivenWrite = Omit<IssueWrite, 'comment'> & { readonly comment?: string };

/** Runs `write` on `host`, giving whether every step was done and the lines it said. */
async function run(host: FakeIssueHost, write: GivenWrite): Promise<{ done: boolean; lines: string[] }> {
  const lines: string[] = [];
  const { comment, ...rest } = write;
  const done = await writeIssue(host, { ...rest, ...(comment === undefined ? {} : { comment: postOf(comment) }) }, (line) => lines.push(line));
  return { done, lines };
}

/**
 * Runs `write` as a label change on `host`, as the tracker and the code host both, giving whether every step was done
 * and the lines it said.
 */
async function label(host: FakeIssueHost, write: Omit<LabelWrite, 'target'>): Promise<{ done: boolean; lines: string[] }> {
  const lines: string[] = [];
  const done = await labelIssue(host, host, openPostGate(), { target: TARGET, ...write }, (line) => lines.push(line));
  return { done, lines };
}

describe('writeIssue', () => {
  it('comments, then closes, saying how the host was reached', async () => {
    const host = new FakeIssueHost();
    assert.deepEqual(await run(host, { target: TARGET, comment: 'Thanks', close: true }), {
      done: true,
      lines: ['ACCESS acme: writes as the test', 'COMMENTED acme/web#7', 'CLOSED acme/web#7'],
    });
    assert.deepEqual(host.calls, [{ kind: 'comment', target: TARGET, body: 'Thanks' }, { kind: 'close', target: TARGET }]);
  });

  it('closes with the reason given, and says it', async () => {
    const host = new FakeIssueHost();
    assert.deepEqual((await run(host, { target: TARGET, close: true, reason: 'not-planned' })).lines, ['ACCESS acme: writes as the test', 'CLOSED acme/web#7 as not-planned']);
    assert.deepEqual(host.calls, [{ kind: 'close', target: TARGET, reason: 'not-planned' }]);
  });

  it('only comments, or only closes, as asked', async () => {
    const commenting = new FakeIssueHost();
    assert.equal((await run(commenting, { target: TARGET, comment: 'Thanks', close: false })).done, true);
    assert.deepEqual(commenting.calls.map((call) => call.kind), ['comment']);
    const closing = new FakeIssueHost();
    assert.deepEqual((await run(closing, { target: TARGET, close: true })).lines, ['ACCESS acme: writes as the test', 'CLOSED acme/web#7']);
    assert.deepEqual(closing.calls.map((call) => call.kind), ['close']);
  });

  it('closes as a duplicate, naming the original by the host id read for it before anything is written', async () => {
    const host = new FakeIssueHost();
    const write: GivenWrite = { target: TARGET, comment: 'Same as #3.', close: true, reason: 'duplicate', duplicateOf: { repo: 'acme/web', number: 3 } };
    assert.deepEqual(await run(host, write), {
      done: true,
      lines: ['ACCESS acme: writes as the test', 'COMMENTED acme/web#7', 'CLOSED acme/web#7 as duplicate of acme/web#3'],
    });
    assert.deepEqual(host.calls, [{ kind: 'comment', target: TARGET, body: 'Same as #3.' }, { kind: 'close', target: TARGET, reason: 'duplicate', duplicateId: 1003 }]);
  });

  it('writes nothing, not even the comment, when the original is missing or its read fails', async () => {
    const write: GivenWrite = { target: TARGET, comment: 'Same as #3.', close: true, reason: 'duplicate', duplicateOf: { repo: 'acme/web', number: 3 } };
    const missing = new FakeIssueHost().readsId({ kind: 'missing' });
    assert.deepEqual(await run(missing, write), {
      done: false,
      lines: ['ACCESS acme: writes as the test', 'FAILED acme/web#7: acme/web#3 is no issue the access can see: name an existing one as the original; nothing was written'],
    });
    assert.deepEqual(missing.calls, []);
    const failing = new FakeIssueHost().readsId({ kind: 'failed', reason: 'gh: HTTP 502' });
    assert.deepEqual((await run(failing, write)).lines.slice(1), ['FAILED acme/web#7: gh: HTTP 502; nothing was written']);
    assert.deepEqual(failing.calls, []);
  });

  it('writes nothing when the host cannot be reached', async () => {
    const host = new FakeIssueHost().unreachable('the keyring is locked');
    assert.deepEqual(await run(host, { target: TARGET, comment: 'Thanks', close: true }), {
      done: false,
      lines: ['FAILED acme/web#7: the keyring is locked; nothing was written'],
    });
    assert.deepEqual(host.calls, []);
  });

  it('closes nothing when the comment fails', async () => {
    const host = new FakeIssueHost().failsComment('HTTP 403');
    assert.deepEqual((await run(host, { target: TARGET, comment: 'Thanks', close: true })).lines.slice(1), ['FAILED acme/web#7: HTTP 403; it was not closed']);
    assert.deepEqual(host.calls.map((call) => call.kind), ['comment']);
  });

  it('says the comment was posted when the close after it fails, so a rerun does not post it twice', async () => {
    const host = new FakeIssueHost().failsClose('HTTP 403');
    assert.deepEqual((await run(host, { target: TARGET, comment: 'Thanks', close: true })).lines.slice(1), [
      'COMMENTED acme/web#7',
      'FAILED acme/web#7: HTTP 403; the comment was posted: rerun teamrig issue close acme/web#7 without --comment',
    ]);
    assert.deepEqual((await run(new FakeIssueHost().failsClose('HTTP 403'), { target: TARGET, close: true })).lines.slice(1), ['FAILED acme/web#7: HTTP 403']);
  });
});

/** Runs a reopen of TARGET on `host`, with `comment` when given, giving whether every step was done and the lines it said. */
async function reopen(host: FakeIssueHost, comment?: string): Promise<{ done: boolean; lines: string[] }> {
  const lines: string[] = [];
  const done = await reopenIssue(trackerOnly(host), { target: TARGET, ...(comment === undefined ? {} : { comment: postOf(comment) }) }, (line) => lines.push(line));
  return { done, lines };
}

describe('reopenIssue', () => {
  it('comments, then reopens, saying how the host was reached', async () => {
    const host = new FakeIssueHost();
    assert.deepEqual(await reopen(host, 'The head moved; reopened to refresh it.'), {
      done: true,
      lines: ['ACCESS acme: writes as the test', 'COMMENTED acme/web#7', 'REOPENED acme/web#7'],
    });
    assert.deepEqual(host.calls, [{ kind: 'comment', target: TARGET, body: 'The head moved; reopened to refresh it.' }, { kind: 'reopen', target: TARGET }]);
  });

  it('only reopens when no comment is given', async () => {
    const host = new FakeIssueHost();
    assert.deepEqual(await reopen(host), { done: true, lines: ['ACCESS acme: writes as the test', 'REOPENED acme/web#7'] });
    assert.deepEqual(host.calls, [{ kind: 'reopen', target: TARGET }]);
  });

  it('writes nothing, not reaching the host, on a tracker that cannot reopen', async () => {
    const host = new FakeIssueHost().withoutReopen();
    assert.deepEqual(await reopen(host, 'Thanks'), {
      done: false,
      lines: ['FAILED acme/web#7: its tracker cannot reopen an issue (plugin API 0.7.0 adds it); nothing was written'],
    });
    assert.deepEqual(host.calls, []);
  });

  it('writes nothing when the host cannot be reached', async () => {
    const host = new FakeIssueHost().unreachable('the keyring is locked');
    assert.deepEqual(await reopen(host, 'Thanks'), { done: false, lines: ['FAILED acme/web#7: the keyring is locked; nothing was written'] });
    assert.deepEqual(host.calls, []);
  });

  it('reopens nothing when the comment fails', async () => {
    const host = new FakeIssueHost().failsComment('HTTP 403');
    assert.deepEqual((await reopen(host, 'Thanks')).lines.slice(1), ['FAILED acme/web#7: HTTP 403; it was not reopened']);
    assert.deepEqual(host.calls.map((call) => call.kind), ['comment']);
  });

  it('says the comment was posted when the reopen after it fails, so a rerun does not post it twice', async () => {
    assert.deepEqual((await reopen(new FakeIssueHost().failsReopen('HTTP 403'), 'Thanks')).lines.slice(1), [
      'COMMENTED acme/web#7',
      'FAILED acme/web#7: HTTP 403; the comment was posted: rerun teamrig issue reopen acme/web#7 without --comment',
    ]);
    assert.deepEqual((await reopen(new FakeIssueHost().failsReopen('HTTP 403'))).lines.slice(1), ['FAILED acme/web#7: HTTP 403']);
  });
});

/** Runs a move of TARGET to `toRepo` on `host`, giving the place it holds now and the lines it said. */
async function transfer(host: FakeIssueHost, toRepo: string, confirmed = true): Promise<{ end: TransferEnd; lines: string[] }> {
  const lines: string[] = [];
  const end = await transferIssue(trackerOnly(host), { target: TARGET, toRepo, confirmed }, (line) => lines.push(line));
  return { end, lines };
}

describe('transferIssue', () => {
  it('reaches both repositories for a write, then moves the issue, saying where it is now', async () => {
    const host = new FakeIssueHost();
    assert.deepEqual(await transfer(host, 'acme/ui'), {
      end: { kind: 'moved', target: { repo: 'acme/ui', number: 107 } },
      lines: ['ACCESS acme: writes as the test', 'ACCESS acme: writes as the test', 'MOVED acme/web#7 -> acme/ui#107'],
    });
    assert.deepEqual(host.calls, [{ kind: 'transfer', target: TARGET, toRepo: 'acme/ui' }]);
  });

  it('only says the move when it is not confirmed, writing nothing', async () => {
    const host = new FakeIssueHost();
    assert.deepEqual((await transfer(host, 'acme/ui', false)), { end: { kind: 'said' }, lines: ['ACCESS acme: writes as the test', 'ACCESS acme: writes as the test', 'WOULD MOVE acme/web#7 -> acme/ui: rerun with --yes to move it'] });
    assert.deepEqual(host.calls, []);
  });

  it('writes nothing, not reaching the host, on a tracker that cannot move an issue or to the repository it is in', async () => {
    const without = new FakeIssueHost().withoutTransfer();
    assert.deepEqual(await transfer(without, 'acme/ui'), { end: { kind: 'failed' }, lines: ['FAILED acme/web#7: its tracker cannot move an issue to another repository; nothing was written'] });
    const host = new FakeIssueHost();
    assert.deepEqual(await transfer(host, 'ACME/Web'), { end: { kind: 'failed' }, lines: ['FAILED acme/web#7: it is in ACME/Web already; nothing was written'] });
    assert.deepEqual([...without.calls, ...host.calls], []);
  });

  it('moves nothing when a repository cannot be reached for a write', async () => {
    const host = new FakeIssueHost().unreachable('the keyring is locked');
    assert.deepEqual(await transfer(host, 'acme/ui'), { end: { kind: 'failed' }, lines: ['FAILED acme/web#7: the keyring is locked; nothing was written'] });
    assert.deepEqual(host.calls, []);
  });

  it("says the tracker's refusal as nothing written, and its failure as it is", async () => {
    const refused = await transfer(new FakeIssueHost().failsTransfer({ kind: 'refused', reason: 'a pull request cannot be moved' }), 'acme/ui');
    assert.deepEqual(refused, { end: { kind: 'failed' }, lines: ['ACCESS acme: writes as the test', 'ACCESS acme: writes as the test', 'FAILED acme/web#7: a pull request cannot be moved; nothing was written'] });
    const failed = await transfer(new FakeIssueHost().failsTransfer({ kind: 'failed', reason: 'HTTP 502' }), 'acme/ui');
    assert.deepEqual(failed, { end: { kind: 'failed' }, lines: ['ACCESS acme: writes as the test', 'ACCESS acme: writes as the test', 'FAILED acme/web#7: HTTP 502'] });
  });
});

describe('editIssueBody', () => {
  /** Runs a body edit of TARGET on `host`, giving whether it was done and the lines it said. */
  async function edit(host: FakeIssueHost, body: string): Promise<{ done: boolean; lines: string[] }> {
    const lines: string[] = [];
    const done = await editIssueBody(host, { target: TARGET, body: postOf(body, 'issue') }, (line) => lines.push(line));
    return { done, lines };
  }

  it('replaces the body, saying how the host was reached and the new length', async () => {
    const host = new FakeIssueHost();
    assert.deepEqual(await edit(host, '## Spec'), { done: true, lines: ['ACCESS acme: writes as the test', 'EDITED acme/web#7: its body is now 7 characters'] });
    assert.deepEqual(host.calls, [{ kind: 'body', target: TARGET, body: '## Spec' }]);
  });

  it('changes nothing when the host cannot be reached, and says the body stayed when the edit fails', async () => {
    const unreachable = new FakeIssueHost().unreachable('the keyring is locked');
    assert.deepEqual(await edit(unreachable, 'b'), { done: false, lines: ['FAILED acme/web#7: the keyring is locked; nothing was changed'] });
    assert.deepEqual(unreachable.calls, []);
    const refused = new FakeIssueHost().failsBody('HTTP 403');
    assert.deepEqual(await edit(refused, 'b'), { done: false, lines: ['ACCESS acme: writes as the test', 'FAILED acme/web#7: HTTP 403; the body is as it was'] });
  });
});

describe('editPostedComment', () => {
  const ACCESS = 'ACCESS acme: writes as the test';

  /** Runs an edit of comment `comment` of TARGET on `host`, giving how it ended and the lines it said. */
  async function edit(host: FakeIssueHost, comment: string, body: string, confirmed: boolean): Promise<{ end: CommentEditEnd; lines: string[] }> {
    const lines: string[] = [];
    const end = await editPostedComment(host, { target: TARGET, comment, body: postOf(body), confirmed }, (line) => lines.push(line));
    return { end, lines };
  }

  it('shows a dry run without --yes, writing nothing, and edits with it, by the id or the link', async () => {
    const host = new FakeIssueHost().holdsComment(TARGET, '42', FAKE_VIEWER, 'old');
    assert.deepEqual(await edit(host, '42', 'newer', false), { end: { kind: 'shown' }, lines: [ACCESS, 'DRY RUN acme/web#7: comment 42, now 3 characters, would become 5; rerun with --yes to edit it'] });
    assert.deepEqual(host.calls, []);
    const link = 'https://example.test/acme/web/issues/7#issuecomment-42';
    assert.deepEqual(await edit(host, link, 'newer', true), { end: { kind: 'edited' }, lines: [ACCESS, 'EDITED acme/web#7: comment 42 is now 5 characters'] });
    assert.equal(host.commentText(TARGET, '42'), 'newer');
  });

  it('takes the author by its login in any case, and writes nothing when the text is already the new one', async () => {
    const host = new FakeIssueHost().holdsComment(TARGET, '42', FAKE_VIEWER.toUpperCase(), 'same');
    assert.deepEqual(await edit(host, '42', 'same', true), { end: { kind: 'shown' }, lines: [ACCESS, 'SAME acme/web#7: comment 42 already says that'] });
    assert.deepEqual(host.calls, []);
  });

  it("refuses another login's comment and a --comment naming none, changing nothing", async () => {
    const host = new FakeIssueHost().holdsComment(TARGET, '42', 'someone', 'theirs');
    const theirs = await edit(host, '42', 'ours', true);
    assert.deepEqual(theirs.end, { kind: 'refused', reason: `comment 42 of acme/web#7 was written by someone, not ${FAKE_VIEWER} whose access writes: only a comment that access posted is edited` });
    const named = await edit(host, 'the last one', 'ours', true);
    assert.equal(named.end.kind, 'refused');
    assert.deepEqual(named.lines, []);
    assert.equal(host.commentText(TARGET, '42'), 'theirs');
    assert.deepEqual(host.calls, []);
  });

  it('fails a tracker without the capability before reaching it, and an unreachable host, a failed viewer or comment read and a missing comment', async () => {
    const without = new FakeIssueHost().withoutCommentEdits();
    assert.deepEqual(await edit(without, '42', 'b', true), { end: { kind: 'failed' }, lines: ['FAILED acme/web#7: its tracker cannot edit a posted comment; nothing was changed'] });
    const unreachable = new FakeIssueHost().unreachable('the keyring is locked');
    assert.deepEqual((await edit(unreachable, '42', 'b', true)).lines, ['FAILED acme/web#7: the keyring is locked; nothing was changed']);
    const noViewer = new FakeIssueHost().holdsComment(TARGET, '42', FAKE_VIEWER, 'a').runsAs({ kind: 'failed', reason: 'HTTP 401' });
    assert.deepEqual((await edit(noViewer, '42', 'b', true)).lines, [ACCESS, 'FAILED acme/web#7: HTTP 401; nothing was changed']);
    const noRead = new FakeIssueHost().failsCommentRead('HTTP 502');
    assert.deepEqual((await edit(noRead, '42', 'b', true)).lines, [ACCESS, 'FAILED acme/web#7: HTTP 502; nothing was changed']);
    const missing = new FakeIssueHost();
    assert.deepEqual((await edit(missing, '42', 'b', true)).lines, [ACCESS, 'FAILED acme/web#7: it holds no comment 42 the access can see; nothing was changed']);
  });

  it('says the comment is as it was when the edit fails', async () => {
    const host = new FakeIssueHost().holdsComment(TARGET, '42', FAKE_VIEWER, 'old').failsCommentEdit('HTTP 403');
    assert.deepEqual(await edit(host, '42', 'new', true), { end: { kind: 'failed' }, lines: [ACCESS, 'FAILED acme/web#7: HTTP 403; comment 42 is as it was'] });
    assert.equal(host.commentText(TARGET, '42'), 'old');
  });
});

describe('labelIssue', () => {
  it('reads that each label to add is there, adds them in one call, then takes off each to remove', async () => {
    const host = new FakeIssueHost().hasLabels('type: bug', 'p1');
    assert.deepEqual(await label(host, { add: ['type: bug', 'p1'], remove: ['needs triage', 'p2'] }), {
      done: true,
      lines: ['ACCESS acme: writes as the test', 'LABELED acme/web#7: "type: bug", "p1"', 'UNLABELED acme/web#7: "needs triage"', 'UNLABELED acme/web#7: "p2"'],
    });
    assert.deepEqual(host.calls, [
      { kind: 'label-add', target: TARGET, labels: ['type: bug', 'p1'] },
      { kind: 'label-remove', target: TARGET, label: 'needs triage' },
      { kind: 'label-remove', target: TARGET, label: 'p2' },
    ]);
  });

  it('makes a label teamrig manages that the repository lacks, then adds it (T3096)', async () => {
    const host = new FakeIssueHost().hasLabels('p2');
    assert.deepEqual(await label(host, { add: ['design', 'p2'], remove: [] }), {
      done: true,
      lines: ['ACCESS acme: writes as the test', 'MADE acme/web: the label "design", one teamrig makes', 'LABELED acme/web#7: "design", "p2"'],
    });
    assert.deepEqual(host.calls, [
      { kind: 'label-create', repo: 'acme/web', label: { name: 'design', color: 'd4c5f9', description: 'Design talk: discussion only, not work to take until it is agreed' } },
      { kind: 'label-add', target: TARGET, labels: ['design', 'p2'] },
    ]);
  });

  it('names the label it made when the add after it fails, as a made label stays in the repository', async () => {
    const refused = new FakeIssueHost().failsLabel('HTTP 403');
    assert.deepEqual((await label(refused, { add: ['design'], remove: [] })).lines.slice(1), [
      'MADE acme/web: the label "design", one teamrig makes',
      'FAILED acme/web#7: HTTP 403; it already made the label "design"',
    ]);
  });

  it('changes nothing on the issue when the make fails, nor when a managed label is asked in another case', async () => {
    const refused = new FakeIssueHost().failsLabelCreate('HTTP 403');
    assert.deepEqual((await label(refused, { add: ['design'], remove: [] })).lines.slice(1), ['FAILED acme/web#7: HTTP 403; nothing was changed']);
    assert.deepEqual(refused.calls.map((call) => call.kind), ['label-create']);
    const cased = new FakeIssueHost();
    assert.deepEqual((await label(cased, { add: ['Design'], remove: [] })).lines.slice(1), [
      'FAILED acme/web#7: acme/web has no label "Design", and it has no .github/labels.json: add it to that file or make it there first, as adding it here would make a new one; nothing was changed',
    ]);
    assert.deepEqual(cased.calls, []);
  });

  it("makes a label the repository's label file names, as that file spells it, reading the file once (T3198)", async () => {
    const area = { name: 'area:cli', color: '1d76db', description: 'Area: the command line' };
    const docs = { name: 'area:docs', color: '0e8a16', description: 'Area: the docs' };
    const host = new FakeIssueHost().hasLabels('p2').holdsLabelFile('acme/web', { kind: 'read', labels: [area, docs] });
    assert.deepEqual(await label(host, { add: ['Area:CLI', 'p2', 'area:docs'], remove: [] }), {
      done: true,
      lines: [
        'ACCESS acme: writes as the test',
        'MADE acme/web: the label "area:cli", as its .github/labels.json names it',
        'MADE acme/web: the label "area:docs", as its .github/labels.json names it',
        'LABELED acme/web#7: "Area:CLI", "p2", "area:docs"',
      ],
    });
    assert.deepEqual(host.calls.slice(0, 2), [
      { kind: 'label-create', repo: 'acme/web', label: area },
      { kind: 'label-create', repo: 'acme/web', label: docs },
    ]);
    assert.deepEqual(host.labelFileReads, ['acme/web']);
  });

  it("makes a missing label the team's github.areaOwners names in the area look, its label file's spec first (T4053)", async () => {
    const host = new FakeIssueHost().hasLabels('p2');
    assert.deepEqual(await label(host, { add: ['Area:Pane', 'p2'], remove: [], areaLabels: ['area:pane'] }), {
      done: true,
      lines: ['ACCESS acme: writes as the test', `MADE acme/web: the label "area:pane", as the team config's github.areaOwners names it`, 'LABELED acme/web#7: "Area:Pane", "p2"'],
    });
    assert.deepEqual(host.calls[0], { kind: 'label-create', repo: 'acme/web', label: areaLabelSpec('area:pane') });
    const filed = { name: 'area:pane', color: '1d76db', description: 'Area: the pane' };
    const both = new FakeIssueHost().holdsLabelFile('acme/web', { kind: 'read', labels: [filed] });
    assert.equal((await label(both, { add: ['area:pane'], remove: [], areaLabels: ['area:pane'] })).done, true);
    assert.deepEqual(both.calls[0], { kind: 'label-create', repo: 'acme/web', label: filed });
  });

  it('makes no area label the repository has, nor one github.areaOwners does not name (T4053)', async () => {
    const has = new FakeIssueHost().hasLabels('area:pane');
    assert.equal((await label(has, { add: ['area:pane'], remove: [], areaLabels: ['area:pane'] })).done, true);
    assert.ok(has.calls.every((call) => call.kind !== 'label-create'));
    const other = new FakeIssueHost();
    assert.deepEqual((await label(other, { add: ['area:cli'], remove: [], areaLabels: ['area:pane'] })).lines.slice(1), [
      'FAILED acme/web#7: acme/web has no label "area:cli", and it has no .github/labels.json: add it to that file or make it there first, as adding it here would make a new one; nothing was changed',
    ]);
    assert.deepEqual(other.calls, []);
  });

  it('reads no label file for a label the repository has or one teamrig makes', async () => {
    const host = new FakeIssueHost().hasLabels('p1');
    assert.equal((await label(host, { add: ['p1', 'design'], remove: [] })).done, true);
    assert.deepEqual(host.labelFileReads, []);
  });

  it("changes nothing for a missing label the file does not name, nor when the file's read fails", async () => {
    const other = new FakeIssueHost().holdsLabelFile('acme/web', { kind: 'read', labels: [{ name: 'area:cli', color: '1d76db', description: 'x' }] });
    assert.deepEqual((await label(other, { add: ['area:cl'], remove: [] })).lines.slice(1), [
      'FAILED acme/web#7: acme/web has no label "area:cl", and its .github/labels.json does not name it: add it to that file or make it there first, as adding it here would make a new one; nothing was changed',
    ]);
    assert.deepEqual(other.calls, []);
    const broken = new FakeIssueHost().holdsLabelFile('acme/web', { kind: 'failed', reason: 'the .github/labels.json of acme/web does not parse: x' });
    assert.deepEqual((await label(broken, { add: ['area:cli'], remove: [] })).lines.slice(1), ['FAILED acme/web#7: the .github/labels.json of acme/web does not parse: x; nothing was changed']);
    assert.deepEqual(broken.calls, []);
  });

  it('makes no label its file gives an unseen character, in the name or the description, and changes nothing (T7902)', async () => {
    const area = { name: 'area:cli', color: '1d76db', description: 'Area: the command line' };
    const hiddenName = { ...area, name: `area:${ZERO_WIDTH_SPACE}cli` };
    const hiddenText = { ...area, description: `Area:${ZERO_WIDTH_SPACE} the command line` };
    for (const [spec, reason] of [
      [hiddenName, /^FAILED acme\/web#7: the label "area:.+cli" holds characters that are not drawn.*; nothing was changed$/u],
      [hiddenText, /^FAILED acme\/web#7: the description of the label "area:cli" holds characters that are not drawn.*; nothing was changed$/u],
    ] as const) {
      // A label that could be made comes first: it is not made either.
      const host = new FakeIssueHost().holdsLabelFile('acme/web', { kind: 'read', labels: [spec] });
      const { done, lines } = await label(host, { add: ['design', spec.name], remove: ['p2'] });
      assert.equal(done, false);
      assert.match(lines.slice(1).join('\n'), reason);
      assert.deepEqual(host.calls, []);
    }
  });

  it('still adds and takes off a label the repository has whose name holds an unseen character (T7902)', async () => {
    const [kept, old] = [`area:${ZERO_WIDTH_SPACE}cli`, `old${ZERO_WIDTH_SPACE}`];
    const host = new FakeIssueHost().hasLabels(kept, old);
    assert.equal((await label(host, { add: [kept], remove: [old] })).done, true);
    assert.deepEqual(host.calls, [
      { kind: 'label-add', target: TARGET, labels: [kept] },
      { kind: 'label-remove', target: TARGET, label: old },
    ]);
  });

  it('changes nothing when a label to add is not one of the repository, or its read fails', async () => {
    const typo = new FakeIssueHost().hasLabels('p1');
    assert.deepEqual(await label(typo, { add: ['p1', 'tpye: bug'], remove: ['p2'] }), {
      done: false,
      lines: ['ACCESS acme: writes as the test', 'FAILED acme/web#7: acme/web has no label "tpye: bug", and it has no .github/labels.json: add it to that file or make it there first, as adding it here would make a new one; nothing was changed'],
    });
    assert.deepEqual(typo.calls, []);
    const unread = new FakeIssueHost().failsLabelRead('HTTP 502');
    assert.deepEqual((await label(unread, { add: ['p1'], remove: [] })).lines.slice(1), ['FAILED acme/web#7: HTTP 502; nothing was changed']);
    assert.deepEqual(unread.calls, []);
  });

  it('changes nothing when the host cannot be reached or the add fails', async () => {
    const locked = new FakeIssueHost().unreachable('the keyring is locked');
    assert.deepEqual((await label(locked, { add: [], remove: ['p1'] })).lines, ['FAILED acme/web#7: the keyring is locked; nothing was changed']);
    const refused = new FakeIssueHost().hasLabels('p1').failsLabel('HTTP 403');
    assert.deepEqual((await label(refused, { add: ['p1'], remove: ['p2'] })).lines.slice(1), ['FAILED acme/web#7: HTTP 403; nothing was changed']);
    assert.deepEqual(refused.calls.map((call) => call.kind), ['label-add']);
  });

  it('says what it already did when taking a label off fails', async () => {
    const host = new FakeIssueHost().failsRemove('p2', 'acme/web#7 does not carry the label "p2", or is not there');
    assert.deepEqual((await label(host, { add: [], remove: ['p2'] })).lines.slice(1), ['FAILED acme/web#7: acme/web#7 does not carry the label "p2", or is not there']);
    const after = new FakeIssueHost().hasLabels('p1').failsRemove('p3', 'HTTP 502');
    assert.deepEqual((await label(after, { add: ['p1'], remove: ['p2', 'p3'] })).lines.slice(2), [
      'UNLABELED acme/web#7: "p2"',
      'FAILED acme/web#7: HTTP 502; it already added "p1", took off "p2"',
    ]);
  });

  it('names each label as the tracker holds it before it looks for it, makes it, adds it or takes it off (T4754)', async () => {
    const hyphens = (name: string): string => name.replace(/\s+/gu, '-');
    const host = new FakeIssueHost().namesLabels(hyphens).hasLabels('good-first-issue');
    assert.deepEqual(await label(host, { add: ['good first issue'], remove: ['needs info'] }), {
      done: true,
      lines: ['ACCESS acme: writes as the test', 'LABELED acme/web#7: "good-first-issue"', 'UNLABELED acme/web#7: "needs-info"'],
    });
    assert.deepEqual(host.calls, [
      { kind: 'label-add', target: TARGET, labels: ['good-first-issue'] },
      { kind: 'label-remove', target: TARGET, label: 'needs-info' },
    ]);
    const lacking = new FakeIssueHost().namesLabels(hyphens);
    assert.deepEqual((await label(lacking, { add: ['status:in progress'], remove: [] })).lines.slice(1), [
      'MADE acme/web: the label "status:in-progress", one teamrig makes',
      'LABELED acme/web#7: "status:in-progress"',
    ]);
    assert.deepEqual(lacking.calls[0], { kind: 'label-create', repo: 'acme/web', label: { name: 'status:in-progress', color: '8957e5', description: 'Work on it is under way' } });
    const filed = new FakeIssueHost().namesLabels(hyphens).holdsLabelFile('acme/web', { kind: 'read', labels: [{ name: 'needs info', color: 'd876e3', description: 'More is needed' }] });
    assert.equal((await label(filed, { add: ['needs info'], remove: [] })).done, true);
    assert.deepEqual(filed.calls[0], { kind: 'label-create', repo: 'acme/web', label: { name: 'needs-info', color: 'd876e3', description: 'More is needed' } });
  });

  it('reads the label file from the code host and writes the labels on the tracker, when they are two hosts (T4619)', async () => {
    const area = { name: 'area:cli', color: '1d76db', description: 'Area: the command line' };
    const tracker = new FakeIssueHost();
    const code = new FakeIssueHost().holdsLabelFile('acme/web', { kind: 'read', labels: [area] });
    const lines: string[] = [];
    const done = await labelIssue(trackerOnly(tracker), codeHostOnly(code), openPostGate(), { target: TARGET, add: ['area:cli'], remove: [] }, (line) => lines.push(line));
    assert.deepEqual([done, lines], [true, ['ACCESS acme: writes as the test', 'MADE acme/web: the label "area:cli", as its .github/labels.json names it', 'LABELED acme/web#7: "area:cli"']]);
    assert.deepEqual([tracker.labelFileReads, code.labelFileReads], [[], ['acme/web']]);
    assert.deepEqual(tracker.calls, [
      { kind: 'label-create', repo: 'acme/web', label: area },
      { kind: 'label-add', target: TARGET, labels: ['area:cli'] },
    ]);
    assert.deepEqual(code.calls, []);
  });
});

/** Each `@ts-expect-error` below fails the typecheck once its line stops being an error; the run shows what untyped code meets. */
describe('a text no gate passed (T7902)', () => {
  const host: Comments & CommentEditable & IssueStore = new FakeIssueHost();

  it('is taken by no port that posts or edits a comment or a body, or opens an issue, in the types or at the run', () => {
    // @ts-expect-error a plain string is no checked post
    assert.throws(() => host.comment(TARGET, 'Thanks'), TypeError);
    // @ts-expect-error nor is the new text of a posted comment
    assert.throws(() => host.commentEdits?.editComment(TARGET, '42', 'new'), TypeError);
    // @ts-expect-error nor is the new body of an issue
    assert.throws(() => host.editBody(TARGET, '## Spec'), TypeError);
    // @ts-expect-error nor is the title or the body of a new issue
    assert.throws(() => host.open({ repo: 'acme/web', title: 'Plain', body: 'Plain', labels: [] }), TypeError);
  });
});

describe('a write on a tracker that is no code host (T4619)', () => {
  it('comments, closes as a duplicate and edits the body with the tracker alone', async () => {
    const host = new FakeIssueHost();
    const lines: string[] = [];
    const original = { repo: 'acme/web', number: 3 };
    assert.equal(await writeIssue(trackerOnly(host), { target: TARGET, comment: postOf('Thanks'), close: true, reason: 'duplicate', duplicateOf: original }, (line) => lines.push(line)), true);
    assert.equal(await editIssueBody(trackerOnly(host), { target: TARGET, body: postOf('## Spec', 'issue') }, (line) => lines.push(line)), true);
    assert.deepEqual(
      host.calls.map((call) => call.kind),
      ['comment', 'close', 'body'],
    );
  });
});
