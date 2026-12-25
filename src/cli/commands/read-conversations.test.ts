import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../../core/guards.ts';
import { INTERFACE_VERSION } from '../../interface/index.ts';
import { CliHarness, TEAM, TEAM_HOME } from '../../testing/cli-harness.ts';
import { rowsOf, served } from '../../testing/read-answers.ts';
import { treeHarness } from '../../testing/team-tree.ts';
import type { TurnLogEntry } from '../../turn-log/entry.ts';
import { TurnLog } from '../../turn-log/store.ts';
import type { ParsedArgs } from '../args.ts';
import { EXIT } from '../runtime.ts';
import { requestOf, sourcesOf } from './read.ts';

const HOUR = 3_600_000;
const READ = ['read', 'conversations', '--json'] as const;

/** Logs a prompt of `session`'s conversation, `hoursAgo` hours before the harness's now. */
async function say(kit: CliHarness, session: string, conversation: string, hoursAgo: number, text: string, changes: Partial<TurnLogEntry> = {}): Promise<void> {
  const at = new Date(kit.clock.now() - hoursAgo * HOUR).toISOString();
  await new TurnLog(kit.files, join(TEAM_HOME, 'state', 'turn-log')).append(session, { at, kind: 'prompt', text, claude: conversation, ...changes });
}

/** Two sessions, alpha's first conversation cleared. */
async function talked(): Promise<CliHarness> {
  const kit = new CliHarness();
  await say(kit, 'alpha', 'a1', 3, 'Fix the gate');
  await say(kit, 'alpha', 'a2', 1, 'context cleared', { kind: 'clear' });
  await say(kit, 'bravo', 'b1', 2, 'Review it');
  return kit;
}

/** The arguments of a `read conversations`, for the sources a follower opens once and keeps. */
const FOLLOWED: ParsedArgs = {
  command: 'read',
  positionals: ['conversations'],
  flags: new Map(),
  switches: new Set(['json']),
  rest: [],
  help: false,
  common: new Map(),
};

function idsOf(answer: JsonRecord): unknown[] {
  return rowsOf(answer, 'conversations').map((row) => row['conversation']);
}

describe('teamrig read conversations (T7950)', () => {
  it('lists every session\'s conversations, newest last line first, the cleared one with its nextAt', async () => {
    const kit = await talked();
    const answer = served(await kit.run(READ));
    assert.deepEqual([answer['interface'], answer['document'], answer['problems'], answer['empty']], [INTERFACE_VERSION, 'conversations', [], null]);
    assert.deepEqual(idsOf(answer), ['a2', 'b1', 'a1']);
    const cleared = rowsOf(answer, 'conversations')[2];
    assert.deepEqual([cleared?.['nextAt'], cleared?.['opening']], [new Date(kit.clock.now() - HOUR).toISOString(), { by: 'person', text: 'Fix the gate' }]);
    assert.deepEqual(idsOf(served(await kit.run([...READ, '--owner', 'bravo']))), ['b1']);
  });

  it('answers unchanged to the revision it served, and moves it with an appended line', async () => {
    const kit = await talked();
    const revision = String(served(await kit.run(READ))['revision']);
    const unless = [...READ, '--unless', `conversations=${revision}`];
    assert.equal(served(await kit.run(unless))['unchanged'], true);
    await say(kit, 'bravo', 'b1', 0, 'And this');
    const moved = served(await kit.run(unless));
    assert.notEqual(moved['revision'], revision);
    assert.deepEqual(idsOf(moved), ['b1', 'a2', 'a1']);
  });

  it('hides a line past the kept hours that its hour\'s file still holds', async () => {
    const kit = new CliHarness();
    // Now is on the hour, so a file ending inside the window holds lines from both sides only once time has moved on.
    await say(kit, 'alpha', 'a1', 24, 'Old');
    await say(kit, 'alpha', 'a1', 23.25, 'Kept');
    await kit.clock.sleep(HOUR / 2);
    const [row] = rowsOf(served(await kit.run(READ)), 'conversations');
    assert.deepEqual([row?.['lines'], row?.['opening']], [1, { by: 'person', text: 'Kept' }]);
  });

  it('says why it serves none: no log yet, nothing of the session asked, the log off', async () => {
    assert.equal(served(await new CliHarness().run(READ))['empty'], 'no-log');
    const kit = await talked();
    assert.equal(served(await kit.run([...READ, '--owner', 'lead']))['empty'], 'none-kept');
    const off = new CliHarness({ ...TEAM, turnLog: { enabled: false } });
    await say(off, 'alpha', 'a1', 1, 'Left from before');
    assert.deepEqual([served(await off.run(READ))['empty'], idsOf(served(await off.run(READ)))], ['log-off', []]);
  });

  it('drops a line past the kept hours from a source a follower opened before', async () => {
    const kit = new CliHarness();
    await say(kit, 'alpha', 'a1', 23.5, 'Soon old');
    await say(kit, 'bravo', 'b1', 1, 'Kept');
    const source = (await sourcesOf(requestOf(FOLLOWED, {}), kit.runtime())).sources.get('conversations');
    assert.ok(source !== undefined);
    const [before, partsBefore] = [await source.build(), await source.parts()];
    await kit.clock.sleep(2 * HOUR);
    const [after, partsAfter] = [await source.build(), await source.parts()];
    assert.deepEqual([before, after].map(({ body }) => JSON.stringify(body).includes('Soon old')), [true, false]);
    assert.notDeepEqual(partsAfter, partsBefore);
  });

  it('refuses a team above: people\'s own words are served to their own team alone', async () => {
    const kit = await treeHarness();
    const result = await kit.run([...READ, '--team', 'web'], { env: { TEAMRIG_TEAM: 'ui' } });
    assert.deepEqual([result.code, result.stdout], [EXIT.usage, []]);
    assert.match(result.stderr.join('\n'), /conversations serves people's own words, to their own team alone \(ui\): ask for it without --team/);
  });
});
