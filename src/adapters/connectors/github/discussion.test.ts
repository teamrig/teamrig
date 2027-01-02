import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { discussionDraftOf, type WrittenDiscussion } from '../../../testing/open-post-gate.ts';
import { openDiscussionThrough, openedDiscussionIn, repoDiscussionsIn, type DiscussionCalls } from './discussion.ts';
import { discussionCreateCall, type GhCall } from './gh.ts';
import { discussionCategoriesArgs } from './queries.ts';
import type { TransferRead, TransferWrite } from './transfer.ts';

const WRITTEN: WrittenDiscussion = { repo: 'acme/web', category: 'Ideas', title: 'A dark theme', body: 'What would it change?' };
const DRAFT = discussionDraftOf(WRITTEN);
const STAMP = '(stamped)';
const PAGE = 'https://github.com/acme/web/discussions/12';
const IDEAS = { id: 'DIC_kwIdeas', name: 'Ideas' };
const SHOW = { id: 'DIC_kwShow', name: 'Show and tell' };

/** The category read's answer, each part of the repository overridable. */
function forum(over: Record<string, unknown> = {}): string {
  return JSON.stringify({ data: { repository: { id: 'R_web', hasDiscussionsEnabled: true, discussionCategories: { nodes: [IDEAS, SHOW] }, ...over } } });
}

/** The opening's answer. */
function opened(number: unknown = 12, url: unknown = PAGE): string {
  return JSON.stringify({ data: { createDiscussion: { discussion: { number, url } } } });
}

/** A fake of the GitHub host's read and write: one answer for each, every call recorded. */
class FakeCalls implements DiscussionCalls {
  readonly reads: { readonly repo: string; readonly args: readonly string[] }[] = [];
  readonly writes: { readonly repo: string; readonly call: GhCall }[] = [];
  private readonly answer: TransferRead;
  private readonly written: TransferWrite;

  constructor(answer: TransferRead = { kind: 'found', stdout: forum() }, written: TransferWrite = { kind: 'done', stdout: opened() }) {
    this.answer = answer;
    this.written = written;
  }

  read(repo: string, args: readonly string[]): Promise<TransferRead> {
    this.reads.push({ repo, args });
    return Promise.resolve(this.answer);
  }

  write(repo: string, call: GhCall): Promise<TransferWrite> {
    this.writes.push({ repo, call });
    return Promise.resolve(this.written);
  }

  stamped(body: string): string {
    return `${body} ${STAMP}`;
  }
}

describe('openDiscussionThrough (T7756)', () => {
  it('reads the categories, then opens the discussion in the one named, its body stamped', async () => {
    const calls = new FakeCalls();
    assert.deepEqual(await openDiscussionThrough(calls, DRAFT), { kind: 'opened', number: 12, url: PAGE });
    assert.deepEqual(calls.reads, [{ repo: 'acme/web', args: discussionCategoriesArgs('acme', 'web') }]);
    assert.deepEqual(calls.writes, [{ repo: 'acme/web', call: discussionCreateCall({ repo: 'R_web', category: IDEAS.id, title: WRITTEN.title, body: `${WRITTEN.body} ${STAMP}` }) }]);
  });

  it('finds a category by its name in any case', async () => {
    const calls = new FakeCalls();
    assert.equal((await openDiscussionThrough(calls, { ...DRAFT, category: 'show AND Tell' })).kind, 'opened');
    assert.deepEqual(calls.writes.map(({ call }) => call), [discussionCreateCall({ repo: 'R_web', category: SHOW.id, title: WRITTEN.title, body: `${WRITTEN.body} ${STAMP}` })]);
  });

  it('refuses before any write: no such category, none at all, discussions off, no such repository, an answer off its shape', async () => {
    const cases: readonly [TransferRead, RegExp][] = [
      [{ kind: 'found', stdout: forum({ discussionCategories: { nodes: [SHOW, { id: 'DIC_kwQa', name: 'Q&A' }] } }) }, /^acme\/web has no discussion category "Ideas": it has Show and tell, Q&A$/],
      [{ kind: 'found', stdout: forum({ discussionCategories: { nodes: [] } }) }, /^acme\/web has no discussion category "Ideas": it has none$/],
      [{ kind: 'found', stdout: forum({ hasDiscussionsEnabled: false }) }, /^acme\/web has its discussions turned off: /],
      [{ kind: 'missing' }, /^acme\/web is not there for the access to it$/],
      [{ kind: 'found', stdout: '{"data":{"repository":null}}' }, /^gh printed the discussion categories of acme\/web in a shape an opening cannot take$/],
    ];
    for (const [answer, reason] of cases) {
      const calls = new FakeCalls(answer);
      const end = await openDiscussionThrough(calls, DRAFT);
      assert.ok(end.kind === 'refused' && reason.test(end.reason), JSON.stringify(end));
      assert.deepEqual(calls.writes, []);
    }
  });

  it('passes a failed read or write on as it is, and says to look before a rerun when the answer names no page', async () => {
    const failedRead = new FakeCalls({ kind: 'failed', reason: 'gh was stopped' });
    assert.deepEqual(await openDiscussionThrough(failedRead, DRAFT), { kind: 'failed', reason: 'gh was stopped' });
    assert.deepEqual(failedRead.writes, []);
    const failedWrite = new FakeCalls(undefined, { kind: 'failed', reason: 'the write was refused' });
    assert.deepEqual(await openDiscussionThrough(failedWrite, DRAFT), { kind: 'failed', reason: 'the write was refused' });
    const blank = await openDiscussionThrough(new FakeCalls(undefined, { kind: 'done', stdout: '{}' }), DRAFT);
    assert.deepEqual(blank, { kind: 'failed', reason: 'gh printed no discussion page: look for it on acme/web before a rerun' });
  });
});

describe('discussion answer readers (T7756)', () => {
  it("takes a repository's id, switch and categories, leaving out a category off its shape", () => {
    const nodes = [IDEAS, { id: 'R_kw1', name: 'Wrong id' }, { id: 'DIC_kw2' }, null];
    assert.deepEqual(repoDiscussionsIn(forum({ discussionCategories: { nodes } })), { id: 'R_web', on: true, categories: [IDEAS] });
    for (const stdout of ['', '[]', '{}', '{"data":null}', forum({ id: 'I_web' }), forum({ hasDiscussionsEnabled: 'yes' }), forum({ discussionCategories: null })]) {
      assert.equal(repoDiscussionsIn(stdout), undefined, stdout);
    }
  });

  it("takes the new discussion's number and page only when the two agree", () => {
    assert.deepEqual(openedDiscussionIn(opened()), { number: 12, url: PAGE });
    for (const stdout of ['', '{}', '{"data":{"createDiscussion":null}}', opened('12'), opened(13), opened(12, 'https://github.com/acme/web/issues/12'), opened(12, `${PAGE}\nOPENED forged`), opened(12, 'http://github.com/acme/web/discussions/12')]) {
      assert.equal(openedDiscussionIn(stdout), undefined, stdout);
    }
  });
});
