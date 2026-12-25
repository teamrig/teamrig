import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../../core/guards.ts';
import { INTERFACE_VERSION } from '../../interface/index.ts';
import { CliHarness, TEAM_HOME } from '../../testing/cli-harness.ts';
import { rowsOf, served } from '../../testing/read-answers.ts';
import { treeHarness } from '../../testing/team-tree.ts';
import { TurnLog } from '../../turn-log/store.ts';
import { EXIT } from '../runtime.ts';

const HOUR = 3_600_000;
const READ = ['read', 'turns', '--json'] as const;
const OF_A1 = [...READ, '--turns-of', 'alpha/a1'] as const;

/** Logs a prompt of `session`'s conversation, `hoursAgo` hours before the harness's now. */
async function say(kit: CliHarness, session: string, conversation: string, hoursAgo: number, text: string): Promise<void> {
  const at = new Date(kit.clock.now() - hoursAgo * HOUR).toISOString();
  await new TurnLog(kit.files, join(TEAM_HOME, 'state', 'turn-log')).append(session, { at, kind: 'prompt', text, claude: conversation });
}

/** Three lines of one conversation, among another's of the same session and another session's. */
async function talked(): Promise<CliHarness> {
  const kit = new CliHarness();
  await say(kit, 'alpha', 'a1', 5, 'first');
  await say(kit, 'alpha', 'a1', 3, 'second');
  await say(kit, 'alpha', 'a2', 2, 'elsewhere');
  await say(kit, 'alpha', 'a1', 1, 'third');
  await say(kit, 'bravo', 'a1', 1, 'not alpha');
  return kit;
}

function textsOf(answer: JsonRecord): unknown[] {
  return rowsOf(answer, 'turns').map((row) => row['text']);
}

describe('teamrig read turns (T7950)', () => {
  it('serves the lines of the one conversation named, oldest first', async () => {
    const answer = served(await (await talked()).run(OF_A1));
    assert.deepEqual(
      [answer['interface'], answer['document'], answer['session'], answer['conversation'], answer['problems'], answer['next'], answer['empty']],
      [INTERFACE_VERSION, 'turns', 'alpha', 'a1', [], null, null],
    );
    assert.deepEqual(textsOf(answer), ['first', 'second', 'third']);
  });

  it('pages back from the newest line, every page at one revision', async () => {
    const kit = await talked();
    const pages: JsonRecord[] = [served(await kit.run([...OF_A1, '--max-bytes', '1']))];
    for (let next = pages[0]?.['next']; typeof next === 'string'; next = pages.at(-1)?.['next']) {
      pages.push(served(await kit.run([...OF_A1, '--max-bytes', '1', '--after', next])));
    }
    assert.deepEqual(pages.map(textsOf), [['third'], ['second'], ['first']]);
    assert.equal(new Set(pages.map((page) => page['revision'])).size, 1);
  });

  it('answers unchanged until the session logs another line', async () => {
    const kit = await talked();
    const held = `turns=${String(served(await kit.run(OF_A1))['revision'])}`;
    await say(kit, 'bravo', 'a1', 0, 'another session');
    assert.equal(served(await kit.run([...OF_A1, '--unless', held]))['unchanged'], true);
    await say(kit, 'alpha', 'a1', 0, 'fourth');
    assert.deepEqual(textsOf(served(await kit.run([...OF_A1, '--unless', held]))), ['first', 'second', 'third', 'fourth']);
  });

  it('answers empty, with why, for a conversation or a session the log holds nothing of', async () => {
    const kit = await talked();
    const unknown = served(await kit.run([...READ, '--turns-of', 'alpha/zz']));
    const gone = served(await kit.run([...READ, '--turns-of', 'gone/a1']));
    const none = served(await new CliHarness().run(OF_A1));
    assert.deepEqual([unknown, gone, none].map((answer) => [answer['empty'], textsOf(answer)]), [['none-kept', []], ['none-kept', []], ['no-log', []]]);
  });

  it('refuses a team above', async () => {
    const result = await (await treeHarness()).run([...OF_A1, '--team', 'web'], { env: { TEAMRIG_TEAM: 'ui' } });
    assert.deepEqual([result.code, result.stdout], [EXIT.usage, []]);
    assert.match(result.stderr.join('\n'), /turns serves people's own words, to their own team alone \(ui\)/);
  });

  for (const [what, argv, words] of [
    ['no conversation named', READ, /turns is one conversation's: name it with --turns-of <session>\/<conversation id>/],
    ['a conversation with no session', [...READ, '--turns-of', 'a1'], /--turns-of takes <session>\/<conversation id>.*got "a1"/],
    ['a conversation id that is a path', [...READ, '--turns-of', 'alpha/../b'], /--turns-of takes <session>\/<conversation id>/],
    ['--turns-of on a run that asks no turns', ['read', 'tasks', '--json', '--turns-of', 'alpha/a1'], /this run does not ask for turns/],
    ['an --after that is no line id', [...OF_A1, '--max-bytes', '9', '--after', 'T1'], /--after takes the id of a line of turns.*got "T1"/],
    ['one --after for two documents', ['read', 'tasks', 'turns', '--json', '--turns-of', 'alpha/a1', '--max-bytes', '9', '--after', 'T1'], /asks for both tasks and turns/],
  ] as const) {
    it(`takes ${what} as a usage error`, async () => {
      const result = await new CliHarness().run(argv);
      assert.deepEqual([result.code, result.stdout], [EXIT.usage, []]);
      assert.match(result.stderr.join('\n'), words);
    });
  }
});
