import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CodeHost } from '../issues/host.ts';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import { codeHostOnly } from '../testing/split-hosts.ts';
import { heldCodeHost } from './held-code-host.ts';
import { outsideText } from './outside-text.ts';

const REPO = 'acme/web';
const WORDS = 'words an outsider wrote';
const HELD = outsideText(WORDS);

/** A sound code host with `reads` in place of its own, whatever they give: a connector built without the types. */
function codeHostWith(reads: object): CodeHost {
  return Object.assign(codeHostOnly(new FakeIssueHost()), { name: 'Loose' }, reads);
}

/** One read a connector answers with `answer`: how a caller asks for it. */
interface Read {
  readonly given: (answer: unknown) => object;
  readonly ask: (codeHost: CodeHost) => Promise<unknown>;
}

const PULLS: Read = { given: (answer) => ({ pulls: () => Promise.resolve(answer) }), ask: (codeHost) => codeHost.pulls(REPO, undefined) };
const JOB_LOG: Read = { given: (answer) => ({ jobLog: () => Promise.resolve(answer) }), ask: (codeHost) => codeHost.jobLog(REPO, 41) };
const POSTS: Read = { given: (answer) => ({ posts: () => Promise.resolve(answer) }), ask: (codeHost) => codeHost.posts(REPO, '2030-01-10T00:00:00Z') };
const PULL_WORK: Read = { given: (answer) => ({ pullWork: () => Promise.resolve(answer) }), ask: (codeHost) => codeHost.pullWork({ repo: REPO, number: 12 }, 'main', 'c'.repeat(40)) };

describe('heldCodeHost', () => {
  it('fails a read that gives a bare string, naming what it is and no word of it', async () => {
    const pull = { title: HELD, head: HELD, failedJobs: [{ name: HELD, id: 41 }] };
    const cases: readonly (readonly [Read, unknown, string])[] = [
      [PULLS, { kind: 'listed', open: [pull, { ...pull, title: WORDS }], changed: [], notes: [] }, "a pull request's title"],
      [PULLS, { kind: 'listed', open: [{ ...pull, head: WORDS }], changed: [], notes: [] }, "a pull request's branch name"],
      [PULLS, { kind: 'listed', open: [pull], changed: [{ ...pull, title: WORDS }], notes: [] }, "a pull request's title"],
      [PULLS, { kind: 'listed', open: [], changed: [{ ...pull, head: WORDS }], notes: [] }, "a pull request's branch name"],
      [PULLS, { kind: 'listed', open: [{ ...pull, failedJobs: [...pull.failedJobs, { name: WORDS, id: 42 }] }], changed: [], notes: [] }, "a failed job's name"],
      [JOB_LOG, { kind: 'read', step: WORDS, lines: HELD }, "a failed step's name"],
      [JOB_LOG, { kind: 'read', step: HELD, lines: WORDS }, "a job's log"],
      [JOB_LOG, { kind: 'read', step: undefined, lines: [WORDS] }, "a job's log"],
      [POSTS, { kind: 'read', posts: [{ text: HELD }, { text: WORDS }], cutAt: undefined, notes: [] }, "a post's text"],
      [PULL_WORK, { kind: 'read', commits: [{ subject: HELD, files: [] }, { subject: WORDS, files: [] }] }, "a commit's subject"],
      [PULL_WORK, { kind: 'read', commits: [{ subject: HELD, files: [{ patch: null }, { patch: HELD }, { patch: WORDS }] }] }, "a commit's patch"],
    ];
    for (const [read, answer, what] of cases) {
      assert.deepEqual(await read.ask(heldCodeHost(codeHostWith(read.given(answer)))), {
        kind: 'failed',
        reason: `the Loose connector gave ${what} it did not hold: it must pass each text it reads through outsideText`,
      });
    }
  });

  it('gives the very answer of a read that held its texts, or that read none', async () => {
    const pull = { title: HELD, head: HELD, failedJobs: [{ name: HELD, id: 41 }] };
    const cases: readonly (readonly [Read, unknown])[] = [
      [JOB_LOG, { kind: 'read', step: HELD, lines: HELD }],
      [JOB_LOG, { kind: 'read', step: undefined, lines: HELD }],
      [JOB_LOG, { kind: 'running' }],
      [JOB_LOG, { kind: 'untaken' }],
      [JOB_LOG, { kind: 'failed', reason: 'the host is down' }],
      [POSTS, { kind: 'read', posts: [{ text: HELD }], cutAt: undefined, notes: ['one note'] }],
      [POSTS, { kind: 'failed', reason: 'the host is down' }],
      [PULL_WORK, { kind: 'read', commits: [{ subject: HELD, files: [{ patch: HELD }, { patch: null }] }] }],
      [PULL_WORK, { kind: 'partial', reason: 'too many commits' }],
      [PULL_WORK, { kind: 'missing' }],
      [PULLS, { kind: 'listed', open: [pull], changed: [pull], notes: ['one note'] }],
      [PULLS, { kind: 'listed', open: [], changed: [], notes: [] }],
      [PULLS, { kind: 'failed', reason: 'the host is down' }],
    ];
    for (const [read, answer] of cases) {
      assert.equal(await read.ask(heldCodeHost(codeHostWith(read.given(answer)))), answer);
    }
  });

  it('asks the connector with every argument its caller gave, the ones a read may leave out too (T8209)', async () => {
    const asked: unknown[][] = [];
    const read = (...args: unknown[]): Promise<unknown> => {
      asked.push(args);
      return Promise.resolve({ kind: 'failed', reason: 'the host is down' });
    };
    const codeHost = heldCodeHost(codeHostWith({ jobLog: read, posts: read, pulls: read, pullWork: read }));
    const target = { repo: REPO, number: 12 };
    await codeHost.jobLog(REPO, 41, true);
    await codeHost.posts(REPO, '2030-01-10T00:00:00Z');
    await codeHost.pulls(REPO, '2030-01-10T00:00:00Z');
    await codeHost.pullWork(target, 'main', 'c'.repeat(40));
    assert.deepEqual(asked, [[REPO, 41, true], [REPO, '2030-01-10T00:00:00Z'], [REPO, '2030-01-10T00:00:00Z'], [target, 'main', 'c'.repeat(40)]]);
  });

  it('passes every other part on as the connector built it, and leaves out what it leaves out', async () => {
    const headPulls = { branchPulls: () => Promise.resolve({ kind: 'read', states: new Map() }) };
    const missing = { kind: 'missing' };
    const codeHost = heldCodeHost(codeHostWith({ headPulls, pullStand: () => Promise.resolve(missing) }));
    assert.equal(codeHost.headPulls, headPulls);
    assert.equal(await codeHost.pullStand({ repo: REPO, number: 12 }), missing);
    assert.equal(heldCodeHost(codeHostWith({ headPulls: undefined })).headPulls, undefined);
  });
});
