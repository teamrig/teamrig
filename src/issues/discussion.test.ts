import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import { discussionDraftOf, type WrittenDiscussion } from '../testing/open-post-gate.ts';
import { trackerOnly } from '../testing/split-hosts.ts';
import { openDiscussion } from './discussion.ts';
import type { HostDiscussion } from './host.ts';

const DRAFT: WrittenDiscussion = { repo: 'acme/web', category: 'Ideas', title: 'A dark theme', body: 'What would it change for you?' };
const ACCESS = 'ACCESS acme: writes as the test';

/** The lines an open said and how it ended. */
async function said(host: FakeIssueHost, draft: WrittenDiscussion = DRAFT): Promise<{ lines: string[]; end: HostDiscussion }> {
  const lines: string[] = [];
  const end = await openDiscussion(trackerOnly(host), discussionDraftOf(draft), (line) => {
    lines.push(line);
  });
  return { lines, end };
}

describe('openDiscussion (T7756)', () => {
  it('opens the discussion and names its page', async () => {
    const host = new FakeIssueHost();
    const url = 'https://host.example/acme/web/discussions/1';
    assert.deepEqual(await said(host), { lines: [ACCESS, `OPENED ${url}: A dark theme`], end: { kind: 'opened', number: 1, url } });
    assert.deepEqual(host.calls, [{ kind: 'discussion', draft: DRAFT }]);
  });

  it('refuses on a tracker with no discussions, before it is reached', async () => {
    const { lines, end } = await said(new FakeIssueHost().withoutDiscussions());
    assert.deepEqual(lines, []);
    assert.equal(end.kind, 'refused');
  });

  it('passes a refusal on for the caller to say, and says why an open failed or the host is unreachable', async () => {
    const refusal = { kind: 'refused', reason: 'acme/web has no category "Ideas"' } as const;
    assert.deepEqual(await said(new FakeIssueHost().failsDiscussion(refusal)), { lines: [ACCESS], end: refusal });
    const failure = { kind: 'failed', reason: 'the host refused the discussion' } as const;
    assert.deepEqual(await said(new FakeIssueHost().failsDiscussion(failure)), { lines: [ACCESS, 'FAILED acme/web: the host refused the discussion'], end: failure });
    const away = new FakeIssueHost().unreachable('no key saved for acme');
    assert.deepEqual((await said(away)).lines, ['FAILED acme/web: no key saved for acme; nothing was opened']);
    assert.deepEqual(away.calls, []);
  });

  it('prints the title on one plain line', async () => {
    const { lines } = await said(new FakeIssueHost(), { ...DRAFT, title: 'A dark\nOPENED forged' });
    assert.equal(lines.length, 2);
    assert.doesNotMatch(lines[1] ?? '', /\n/u);
  });
});
