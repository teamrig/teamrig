import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isRecord, recordField, type JsonRecord } from '../../core/guards.ts';
import { LruAnswerCache } from '../../serve/answer-cache.ts';
import type { ReadOutcome } from '../../serve/read-route.ts';
import type { CliHarness } from '../../testing/cli-harness.ts';
import { treeHarness } from '../../testing/team-tree.ts';
import { EXIT } from '../runtime.ts';
import { READ_QUERY_FLAGS, serveReadAnswers } from './serve-read.ts';

async function add(kit: CliHarness, team: string, title: string, owner: string): Promise<void> {
  const added = await kit.run(['add', '--session', 'lead', '--title', title, '--description', 'what and why', '--priority', 'p2', '--owner', owner], { env: { TEAMRIG_TEAM: team } });
  assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
}

/** The answers as the JSON the page is sent. */
function sentOf(outcome: ReadOutcome): JsonRecord[] {
  assert.equal(outcome.kind, 'answers', outcome.kind === 'answers' ? '' : outcome.message);
  return outcome.kind === 'answers'
    ? outcome.answers.map((answer) => {
        const parsed: unknown = JSON.parse(JSON.stringify(answer));
        assert.ok(isRecord(parsed));
        return parsed;
      })
    : [];
}

function titlesOf(answer: JsonRecord | undefined): unknown[] {
  const tasks = answer?.['tasks'];
  return Array.isArray(tasks) ? tasks.filter(isRecord).map((task) => recordField(task, 'title')?.['text']) : [];
}

describe('serveReadAnswers', () => {
  it('answers each document the query lists, in its order, for any team of the kit home', async () => {
    const kit = await treeHarness();
    await add(kit, 'ops', 'Of ops', 'run');
    const answers = serveReadAnswers(kit.runtime({ cwd: '/elsewhere' }), new LruAnswerCache());
    const [tasks, plan] = sentOf(await answers(new URLSearchParams('documents=tasks,plan&team=ops')));
    assert.deepEqual([tasks?.['document'], plan?.['document'], titlesOf(tasks)], ['tasks', 'plan', ['Of ops']]);
  });

  it('answers unchanged for the revision the query holds, as read does', async () => {
    const kit = await treeHarness();
    const answers = serveReadAnswers(kit.runtime(), new LruAnswerCache());
    const [first] = sentOf(await answers(new URLSearchParams('documents=tasks&team=web')));
    const revision = first?.['revision'];
    assert.ok(typeof revision === 'string');
    const [again] = sentOf(await answers(new URLSearchParams({ documents: 'tasks', team: 'web', unless: `tasks=${revision}` })));
    assert.deepEqual([again?.['unchanged'], again?.['revision']], [true, revision]);
  });

  it('builds an answer once per revision, keeping it in the cache it is given', async () => {
    const kit = await treeHarness();
    const cache = new LruAnswerCache();
    const answers = serveReadAnswers(kit.runtime(), cache);
    const [first] = sentOf(await answers(new URLSearchParams('documents=tasks&team=ops')));
    const [second] = sentOf(await answers(new URLSearchParams('documents=tasks&team=ops')));
    assert.deepEqual([cache.size, second], [1, first]);
  });

  it('refuses a query read cannot take with read\'s own words', async () => {
    const kit = await treeHarness();
    const answers = serveReadAnswers(kit.runtime(), new LruAnswerCache());
    const cases: readonly (readonly [string, RegExp])[] = [
      ['team=ops', /^read needs a document: tasks, inbox/],
      ['documents=weather', /^unknown document "weather"/],
      ['documents=tasks&team=../x', /is not a team id/],
      ['documents=tasks&json=1', /^unknown query key "json"; a read takes documents, team, session/],
      ['documents=tasks&team=ops&team=web', /^query key team is given twice$/],
      ['documents=inbox&team=ops', /^inbox is one session's/],
    ];
    for (const [query, message] of cases) {
      const outcome = await answers(new URLSearchParams(query));
      assert.equal(outcome.kind, 'usage', query);
      assert.match(outcome.kind === 'usage' ? outcome.message : '', message, query);
    }
  });

  it('hands every flag of read to read\'s own checks, none refused as an unknown key', async () => {
    const kit = await treeHarness();
    const answers = serveReadAnswers(kit.runtime(), new LruAnswerCache());
    for (const flag of READ_QUERY_FLAGS) {
      const outcome = await answers(new URLSearchParams({ [flag]: '!' }));
      const message = outcome.kind === 'answers' ? '' : outcome.message;
      assert.doesNotMatch(message, /unknown query key/, flag);
    }
  });

  it('refuses a team the kit home does not hold as read refuses it', async () => {
    const kit = await treeHarness();
    const outcome = await serveReadAnswers(kit.runtime(), new LruAnswerCache())(new URLSearchParams('documents=tasks&team=nowhere'));
    assert.notEqual(outcome.kind, 'answers');
  });
});
