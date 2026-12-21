import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { IssueTarget } from '../../../plugin-api/index.ts';
import { issueReadArgs, issueTransferArgs, repoReadArgs } from './gh.ts';
import { issueNodeIn, movedNumberIn, repoNodeIn, transferThrough, type TransferCalls, type TransferRead, type TransferWrite } from './transfer.ts';

const TARGET: IssueTarget = { repo: 'acme/web', number: 7 };
const ISSUE = JSON.stringify({ node_id: 'I_kwDOweb7', number: 7 });
const MOVED = JSON.stringify({ data: { transferIssue: { issue: { number: 31 } } } });

/** A repository read's answer: its node id, its name as GitHub spells it and whether it is private. */
function repo(id: string, name: string, hidden = false): string {
  return JSON.stringify({ node_id: id, full_name: name, private: hidden });
}

/** A fake of the GitHub host's reads and write: answers by the read's path, records every call with its access. */
class FakeCalls implements TransferCalls {
  readonly reads: { readonly via: string; readonly args: readonly string[] }[] = [];
  readonly writes: { readonly target: IssueTarget; readonly args: readonly string[] }[] = [];
  private readonly answers: ReadonlyMap<string, TransferRead>;
  private readonly written: TransferWrite;

  constructor(answers: ReadonlyMap<string, TransferRead>, written: TransferWrite = { kind: 'done', stdout: MOVED }) {
    this.answers = answers;
    this.written = written;
  }

  read(via: string, args: readonly string[]): Promise<TransferRead> {
    this.reads.push({ via, args });
    return Promise.resolve(this.answers.get(args[1] ?? '') ?? { kind: 'missing' });
  }

  write(target: IssueTarget, args: readonly string[]): Promise<TransferWrite> {
    this.writes.push({ target, args });
    return Promise.resolve(this.written);
  }
}

/** The fake's answers: the issue, its repository and the one it moves to, each overridable. */
function answers(over: Record<string, TransferRead> = {}): Map<string, TransferRead> {
  return new Map<string, TransferRead>(
    Object.entries({
      'repos/acme/web/issues/7': { kind: 'found', stdout: ISSUE },
      'repos/acme/web': { kind: 'found', stdout: repo('R_web', 'acme/web') },
      'repos/acme/docs': { kind: 'found', stdout: repo('R_docs', 'Acme/Docs') },
      ...over,
    }),
  );
}

describe('transferThrough (T7571)', () => {
  it('reads the issue and both repositories with the access of the issue, then moves it to the place GitHub names', async () => {
    const calls = new FakeCalls(answers());
    assert.deepEqual(await transferThrough(calls, TARGET, 'acme/docs'), { kind: 'moved', target: { repo: 'Acme/Docs', number: 31 } });
    assert.deepEqual(calls.reads, [
      { via: 'acme/web', args: issueReadArgs(TARGET) },
      { via: 'acme/web', args: repoReadArgs('acme/web') },
      { via: 'acme/web', args: repoReadArgs('acme/docs') },
    ]);
    assert.deepEqual(calls.writes, [{ target: TARGET, args: issueTransferArgs('I_kwDOweb7', 'R_docs') }]);
  });

  it('moves from a private repository to a private one, and from a public one to a private one', async () => {
    for (const [from, to] of [[true, true], [false, true]] as const) {
      const calls = new FakeCalls(answers({ 'repos/acme/web': { kind: 'found', stdout: repo('R_web', 'acme/web', from) }, 'repos/acme/docs': { kind: 'found', stdout: repo('R_docs', 'acme/docs', to) } }));
      assert.equal((await transferThrough(calls, TARGET, 'acme/docs')).kind, 'moved');
    }
  });

  it('refuses before any write: a pull request, another owner, private to public, a repository or issue not there, an answer off its shape', async () => {
    const cases: readonly [Record<string, TransferRead>, RegExp][] = [
      [{ 'repos/acme/web/issues/7': { kind: 'found', stdout: JSON.stringify({ node_id: 'PR_kw7', pull_request: {} }) } }, /^acme\/web#7 is a pull request, which GitHub does not move$/],
      [{ 'repos/acme/docs': { kind: 'found', stdout: repo('R_docs', 'other/docs') } }, /only between repositories of one owner, and other\/docs is not acme's$/],
      [{ 'repos/acme/web': { kind: 'found', stdout: repo('R_web', 'acme/web', true) } }, /from a private repository to a public one, and Acme\/Docs is public$/],
      [{ 'repos/acme/docs': { kind: 'missing' } }, /^the repository acme\/docs is not there for the access to acme\/web$/],
      [{ 'repos/acme/web/issues/7': { kind: 'missing' } }, /^acme\/web#7 is not there for the access to acme\/web$/],
      [{ 'repos/acme/web/issues/7': { kind: 'found', stdout: '{"node_id":"R_kw7"}' } }, /^gh printed acme\/web#7 in a shape a move cannot take$/],
      [{ 'repos/acme/docs': { kind: 'found', stdout: '{"node_id":"R_docs"}' } }, /^gh printed the repository acme\/docs in a shape a move cannot take$/],
    ];
    for (const [over, reason] of cases) {
      const calls = new FakeCalls(answers(over));
      const end = await transferThrough(calls, TARGET, 'acme/docs');
      assert.ok(end.kind === 'refused' && reason.test(end.reason), JSON.stringify(end));
      assert.deepEqual(calls.writes, []);
    }
  });

  it('passes a failed read or write on as it is, and fails a taken move whose answer names no number', async () => {
    const failedRead = new FakeCalls(answers({ 'repos/acme/web': { kind: 'failed', reason: 'gh was stopped' } }));
    assert.deepEqual(await transferThrough(failedRead, TARGET, 'acme/docs'), { kind: 'failed', reason: 'gh was stopped' });
    assert.deepEqual(failedRead.writes, []);
    const failedWrite = new FakeCalls(answers(), { kind: 'failed', reason: 'the token may not move acme/web#7' });
    assert.deepEqual(await transferThrough(failedWrite, TARGET, 'acme/docs'), { kind: 'failed', reason: 'the token may not move acme/web#7' });
    const blank = await transferThrough(new FakeCalls(answers(), { kind: 'done', stdout: '{}' }), TARGET, 'acme/docs');
    assert.ok(blank.kind === 'failed' && blank.reason.endsWith('look on GitHub before a rerun'), JSON.stringify(blank));
  });
});

describe('transfer answer readers (T7571)', () => {
  it("takes an issue's node id, and a pull request's as a pull request, and nothing off those shapes", () => {
    assert.deepEqual(issueNodeIn(ISSUE), { id: 'I_kwDOweb7', pull: false });
    assert.deepEqual(issueNodeIn('{"node_id":"PR_kw7","pull_request":{"url":"u"}}'), { id: 'PR_kw7', pull: true });
    for (const stdout of ['', 'not json', '[]', '{}', '{"node_id":7}', '{"node_id":"R_kw7"}', '{"node_id":"I_bad id"}', '{"node_id":"PR_kw7"}']) {
      assert.equal(issueNodeIn(stdout), undefined, stdout);
    }
  });

  it("takes a repository's node id, name and privacy, and nothing off those shapes", () => {
    assert.deepEqual(repoNodeIn(repo('R_web', 'acme/web', true)), { id: 'R_web', name: 'acme/web', private: true });
    for (const stdout of ['', '[]', '{"node_id":"R_web","full_name":"acme/web"}', repo('I_web', 'acme/web'), repo('R_web', 'acme'), '{"node_id":"R_web","full_name":"acme/web","private":"no"}']) {
      assert.equal(repoNodeIn(stdout), undefined, stdout);
    }
  });

  it("takes the moved issue's number only as a positive safe integer", () => {
    assert.equal(movedNumberIn(MOVED), 31);
    for (const stdout of ['', '{}', '{"data":{"transferIssue":null}}', '{"data":{"transferIssue":{"issue":{"number":0}}}}', '{"data":{"transferIssue":{"issue":{"number":"31"}}}}', '{"data":{"transferIssue":{"issue":{"number":1.5}}}}']) {
      assert.equal(movedNumberIn(stdout), undefined, stdout);
    }
  });
});
