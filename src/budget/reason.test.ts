import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeReasonContext } from '../testing/fake-reason-context.ts';
import { shippedToolUse } from '../testing/shipped-transcripts.ts';
import { NO_REASON_CONTEXT, reasonsOf, signalOf, type ReasonContext, type ReasonTool, type TurnOpening } from './reason.ts';
import type { Reason } from './reasons.ts';

const bash = (command: string): ReasonTool => shippedToolUse('Bash', { command });
const powershell = (command: string): ReasonTool => shippedToolUse('PowerShell', { command });
const skill = (name: string): ReasonTool => shippedToolUse('Skill', { skill: name });
const read = (path: string): ReasonTool => shippedToolUse('Read', { file_path: path });
const edit = (path: string): ReasonTool => shippedToolUse('Edit', { file_path: path });

const signal = (tool: ReasonTool, context: ReasonContext = NO_REASON_CONTEXT): Reason | undefined => signalOf([tool], context);

function turn(opening: TurnOpening, calls: readonly (readonly ReasonTool[])[], context: ReasonContext = NO_REASON_CONTEXT, tasks: readonly string[] = []): readonly Reason[] {
  return reasonsOf({ opening, calls, tasks }, context);
}

describe('signalOf, the reviews', () => {
  it('reads the lead\'s approval from teamrig approve and the approvals skill', () => {
    assert.equal(signal(bash('teamrig approve T1 --head abc --session lead')), 'review:lead-approval');
    assert.equal(signal(bash('node /kit/dist/cli/main.js approve T1')), 'review:lead-approval');
    assert.equal(signal(skill('teamrig:approvals')), 'review:lead-approval');
  });

  it('reads a security review from an exec verdict and the security skills, not from a request', () => {
    assert.equal(signal(bash('teamrig exec approve r12')), 'review:security');
    assert.equal(signal(bash('teamrig exec refuse r12 --reason x')), 'review:security');
    assert.equal(signal(bash('teamrig exec escalate r12')), 'review:security');
    assert.equal(signal(skill('security-monitor')), 'review:security');
    assert.equal(signal(skill('teamrig:security')), 'review:security');
    assert.equal(signal(bash('teamrig exec request -- npm i')), undefined);
  });

  it('splits a pull request review by its author, through the guarded route and a raw gh', () => {
    const context = new FakeReasonContext({ authors: new Map([[7, 'outside'], [8, 'team'], [9, 'bot']]) });
    assert.equal(signal(bash('teamrig gh -- pr view 7 --comments'), context), 'review:outside-pr');
    assert.equal(signal(bash('teamrig gh -- pr diff https://github.com/o/r/pull/7'), context), 'review:outside-pr');
    assert.equal(signal(bash('teamrig gh -- pr review 8 --approve'), context), 'review:own-pr');
    assert.equal(signal(bash('gh pr checkout 9'), context), 'review:external-tool');
  });

  it('counts a pull request of an unknown author, or the branch\'s own, as the team\'s', () => {
    assert.equal(signal(bash('teamrig gh -- pr view 7')), 'review:own-pr');
    assert.equal(signal(bash('teamrig gh -- pr view')), 'review:own-pr');
  });

  it("takes the plugin's intake skill as an outside review, and no repository's own skill", () => {
    assert.equal(signal(skill('teamrig:intake')), 'review:outside-pr');
    assert.notEqual(signal(skill('dev-github-intake')), 'review:outside-pr');
  });

  it('reads a CI review from a run read or rerun', () => {
    assert.equal(signal(bash('teamrig gh -- run view 123 --log-failed')), 'review:ci');
    assert.equal(signal(bash('teamrig gh -- run rerun 123 --failed')), 'review:ci');
    assert.equal(signal(bash('teamrig ci rerun 123')), 'review:ci');
  });

  it('leaves gh calls that review nothing', () => {
    assert.equal(signal(bash('teamrig gh -- pr list')), undefined);
    assert.equal(signal(bash('teamrig gh -- run list')), undefined);
    assert.equal(signal(bash('teamrig gh -- api repos/o/r')), undefined);
  });

  it('never reads a signal a call only quotes', () => {
    assert.equal(signal(bash('echo "teamrig approve T1"')), undefined);
    assert.equal(signal(bash('git commit -m "run teamrig gh -- pr view 7"')), undefined);
  });
});

describe('signalOf, the other reasons', () => {
  it('reads a refresh from a handover read or write and teamrig refresh', () => {
    assert.equal(signal(read('C:/kit/teams/a/handover/b.md')), 'refresh');
    assert.equal(signal(edit('/kit/teams/a/handover/b.md')), 'refresh');
    assert.equal(signal(bash('cat /kit/teams/a/handover/b.md')), 'refresh');
    assert.equal(signal(powershell('Get-Content C:\\teams\\a\\handover\\b.md')), 'refresh');
    assert.equal(signal(bash('teamrig refresh --session a')), 'refresh');
    assert.equal(signal(read('/repo/src/a.ts')), undefined);
  });

  it('reads a rerun from a queue or merge step the ledger holds as failed, and only that step', () => {
    const context = new FakeReasonContext({ failed: [{ what: 'check', task: 'T1' }] });
    assert.equal(signal(bash('teamrig queue --what check --task T1 -- npm run check'), context), 'rerun');
    assert.equal(signal(bash('teamrig queue --what=check --task=T1 -- npm run check'), context), 'rerun');
    assert.equal(signal(bash('teamrig queue --what check --task T2 -- npm run check'), context), undefined);
    assert.equal(signal(bash('teamrig queue --what check --task T1 -- npm run check')), undefined);
  });

  it('takes the strongest of a call\'s signals', () => {
    assert.equal(signalOf([read('/k/handover/a.md'), bash('teamrig approve T1')], NO_REASON_CONTEXT), 'review:lead-approval');
    assert.equal(signal(bash('teamrig refresh; teamrig exec approve r1')), 'review:security');
  });
});

describe('reasonsOf, a turn', () => {
  it('keeps a review on the calls after it that have no signal, until another signal', () => {
    const reasons = turn('prompt', [[bash('teamrig approve T1 --dry')], [read('/repo/src/a.ts')], [bash('git diff main')], [], [read('/k/handover/a.md')], [edit('/repo/src/a.ts')]]);
    assert.deepEqual(reasons, ['review:lead-approval', 'review:lead-approval', 'review:lead-approval', 'review:lead-approval', 'refresh', 'work']);
  });

  it('holds a pushed turn as a wake up to its first call that does work', () => {
    const reasons = turn('pushed', [[], [bash('teamrig inbox read')], [edit('/repo/src/a.ts')], [bash('teamrig list')]]);
    assert.deepEqual(reasons, ['wake', 'wake', 'work', 'coordination']);
  });

  it('holds a compaction\'s summary as a refresh up to its first call that does work', () => {
    assert.deepEqual(turn('continuation', [[bash('teamrig list')], [bash('npm test')]]), ['refresh', 'work']);
  });

  it('splits a prompted turn into coordination and work as the rollup\'s classes do', () => {
    const reasons = turn('prompt', [[], [bash('teamrig list')], [bash('npm test')], [], [bash('teamrig set T1 --status done')]]);
    assert.deepEqual(reasons, ['coordination', 'coordination', 'work', 'work', 'coordination']);
  });

  it('counts the calls before a transcript\'s first prompt as work', () => {
    assert.deepEqual(turn('none', [[], [bash('teamrig list')]]), ['work', 'work']);
  });

  it('reads a turn of only status reads on a waiting task as a wait, and no other', () => {
    const context = new FakeReasonContext({ waiting: ['T1'] });
    const calls = [[bash('teamrig show T1')], [bash('git -C /repo log --oneline -3')], [bash('tail -5 /logs/q.log | grep PASS')]];
    assert.deepEqual(turn('pushed', calls, context, ['T1']), ['wait', 'wait', 'wait']);
    assert.deepEqual(turn('pushed', calls, context, ['T2']), ['wake', 'wake', 'wake']);
    assert.deepEqual(turn('pushed', [...calls, [read('/repo/a.ts')]], context, ['T1']), ['wake', 'wake', 'wake', 'work']);
    assert.deepEqual(turn('pushed', [[]], context, ['T1']), ['wake']);
  });

  it('marks every review a re-review when a task the turn names had its approval dropped', () => {
    const context = new FakeReasonContext({ dropped: ['T1'] });
    assert.deepEqual(turn('prompt', [[bash('teamrig approve T1')], [read('/repo/a.ts')], [edit('/repo/a.ts')]], context, ['T1']).slice(0, 2), ['review:re-review', 'review:re-review']);
    assert.deepEqual(turn('prompt', [[bash('npm test')]], context, ['T1']), ['work']);
    assert.deepEqual(turn('prompt', [[bash('teamrig approve T2')]], context, ['T2']), ['review:lead-approval']);
  });

  it('finds none of the register, sync or ledger reasons with no context', () => {
    const reasons = turn('pushed', [[bash('teamrig show T1')], [bash('teamrig queue --what check --task T1 -- npm run check')]], NO_REASON_CONTEXT, ['T1']);
    assert.deepEqual(reasons, ['wake', 'work']);
  });
});
