import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FollowLooks, FollowOutcome } from '../../serve/events-route.ts';
import type { CliHarness } from '../../testing/cli-harness.ts';
import { treeHarness } from '../../testing/team-tree.ts';
import { EXIT } from '../runtime.ts';
import { EVENTS_QUERY_FLAGS, serveFollow } from './serve-events.ts';

async function add(kit: CliHarness, team: string, title: string): Promise<void> {
  const added = await kit.run(['add', '--session', 'lead', '--title', title, '--description', 'what and why', '--priority', 'p2', '--owner', 'run'], { env: { TEAMRIG_TEAM: team } });
  assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
}

function looksOf(outcome: FollowOutcome): FollowLooks {
  if (outcome.kind !== 'looks') {
    assert.fail(outcome.message);
  }
  return outcome.looks;
}

describe('serveFollow', () => {
  it('looks at the documents the query follows, for any team of the kit home, and sees a change move a revision', async () => {
    const kit = await treeHarness();
    const looks = looksOf(await serveFollow(kit.runtime({ cwd: '/elsewhere' }))(new URLSearchParams('documents=tasks,config&team=ops')));
    try {
      assert.equal(looks.due(), true);
      const before = await looks.look();
      await add(kit, 'ops', 'Of ops');
      const after = await looks.look();
      assert.deepEqual(before.map((entry) => entry.document), ['tasks', 'config']);
      assert.notEqual(after[0]?.revision, before[0]?.revision);
      assert.equal(after[1]?.revision, before[1]?.revision);
    } finally {
      looks.close();
    }
  });

  it('refuses a query events cannot take with events\' own words', async () => {
    const kit = await treeHarness();
    const follow = serveFollow(kit.runtime());
    const cases: readonly (readonly [string, RegExp])[] = [
      ['documents=weather&team=ops', /^--documents takes <document>.*; got "weather"$/],
      ['documents=tasks&team=../x', /is not a team id/],
      ['documents=tasks&publish=1', /^unknown query key "publish"; events takes documents, team, session/],
      ['documents=tasks&team=ops&team=web', /^query key team is given twice$/],
      ['documents=inbox&team=ops', /^inbox is one session's/],
    ];
    for (const [query, message] of cases) {
      const outcome = await follow(new URLSearchParams(query));
      assert.equal(outcome.kind, 'usage', query);
      assert.match(outcome.kind === 'usage' ? outcome.message : '', message, query);
    }
  });

  it('hands every flag of events to events\' own checks, none refused as an unknown key', async () => {
    const kit = await treeHarness();
    const follow = serveFollow(kit.runtime());
    for (const flag of EVENTS_QUERY_FLAGS) {
      const outcome = await follow(new URLSearchParams({ [flag]: '!' }));
      const message = outcome.kind === 'looks' ? '' : outcome.message;
      assert.doesNotMatch(message, /unknown query key/, flag);
    }
  });

  it('refuses a team the kit home does not hold', async () => {
    const kit = await treeHarness();
    const outcome = await serveFollow(kit.runtime())(new URLSearchParams('documents=tasks&team=nowhere'));
    assert.notEqual(outcome.kind, 'looks');
  });
});
