import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { CLAIM_DAYS, formatClaims } from '../../issues/claim.ts';
import type { PostGate } from '../../outside-text/post-gate.ts';
import { CliHarness, TEAM_HOME } from '../../testing/cli-harness.ts';
import { FakeIssueHost } from '../../testing/fake-issue-host.ts';
import { testHostIssue } from '../../testing/host-issue.ts';
import { openPostGate } from '../../testing/open-post-gate.ts';
import { openTeamKit, requireConfig } from '../kit.ts';
import { CLAIM_REPLY, claimWrites, recordClaims, RELEASE_REPLY, type ClaimOutcome } from './issue-claim.ts';

const REPO = 'acme/web';
const CLAIMS = join(TEAM_HOME, 'state', 'connectors', 'github', 'claims.json');
const HOUR = 3_600_000;
const TARGET = { repo: REPO, number: 8 };

/** Ends the run-out claim of TARGET on a tracker that holds labels in capitals, its posts behind `gate`. */
async function endRunOutClaim(gate: PostGate): Promise<{ host: FakeIssueHost; outcome: ClaimOutcome }> {
  const harness = new CliHarness();
  const runtime = harness.runtime();
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const now = harness.clock.now();
  const made = now - (CLAIM_DAYS * 24 * HOUR + HOUR);
  await harness.files.write(CLAIMS, formatClaims({ claims: [{ ...TARGET, login: 'ada', at: made }], checked: new Map([[REPO, made]]) }));
  const host = new FakeIssueHost().namesLabels((label) => label.toUpperCase()).hasLabels('STATUS:OPEN');
  const outcome = await recordClaims(runtime, kit, config, {
    host,
    labelFiles: host,
    gate,
    read: new Map([[REPO, [testHostIssue(8, { assignees: ['ada'], labels: ['STATUS:CLAIMED'] })]]]),
    started: now,
    writes: 10,
  });
  return { host, outcome };
}

/** What ending the claim changes on the issue, before the reply. */
const ENDED = [
  { kind: 'unassign', target: TARGET, login: 'ada' },
  { kind: 'label-add', target: TARGET, labels: ['STATUS:OPEN'] },
  { kind: 'label-remove', target: TARGET, label: 'STATUS:CLAIMED' },
];

describe('recordClaims on a tracker that holds a label under another name (T4754)', () => {
  it("swaps a run-out claim's status label by the names the tracker holds the two under, and counts the swap's writes", async () => {
    const { host, outcome } = await endRunOutClaim(openPostGate());
    assert.deepEqual(host.calls, [...ENDED, { kind: 'comment', target: TARGET, body: RELEASE_REPLY }]);
    assert.equal(outcome.writes, claimWrites(true));
  });
});

describe('the reply of a claim (T7902)', () => {
  it('passes the gate of a team that keeps out nothing of its own, made or ended', () => {
    for (const text of [CLAIM_REPLY, RELEASE_REPLY]) {
      assert.equal(openPostGate()({ subject: 'the claim reply', kind: 'comment', text }).kind, 'post', text);
    }
  });

  it('is not posted when it holds a word the owner keeps out, and the claim still ends', async () => {
    const { host, outcome } = await endRunOutClaim(openPostGate({ ownerWords: ['issue is free'] }));
    assert.deepEqual(host.calls, ENDED);
    assert.ok(outcome.lines.some((line) => line.startsWith('FAILED acme/web#8: the reply: the claim reply ')), outcome.lines.join('\n'));
    assert.ok(outcome.lines.every((line) => !line.startsWith('REPLIED')));
  });
});
