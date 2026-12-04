import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import { INTERFACE_VERSION } from '../../interface/index.ts';
import { CliHarness, TEAM, TEAM_HOME } from '../../testing/cli-harness.ts';
import { problemsOf, rowsOf, served } from '../../testing/read-answers.ts';

const HOUR = 3_600_000;
const READ_REPLIES = ['read', 'replies', '--json'] as const;
const REPLIES = join(TEAM_HOME, 'state', 'replies.json');
const OLDER_REPLIES = join(TEAM_HOME, 'state', 'github-clocks.json');
const GITHUB_TEAM: JsonRecord = { ...TEAM, github: { repos: ['acme/web'] } };

function row(number: number, kind: string, owner: string, since: number, assignedTo = ''): JsonRecord {
  return { tracker: 'github', repo: 'acme/web', ref: `gh:acme/web#${number}`, kind, owner, title: `Thread ${number}`, author: 'stranger', assignedTo, since };
}

/** A replies file holding a feature ask of bravo's (#4) and a bug of lead's assigned to alpha (#9), an hour apart. */
async function holdReplies(kit: CliHarness, ...more: unknown[]): Promise<void> {
  const since = kit.clock.now() - 2 * HOUR;
  await kit.files.write(REPLIES, JSON.stringify({ v: 2, clocks: [row(4, 'feature', 'bravo', since), row(9, 'bug', 'lead', since + HOUR, 'alpha'), ...more] }));
}

/** Each served reply as its ref and answerer, in the served order. */
function owedOf(answer: JsonRecord): unknown[][] {
  return rowsOf(answer, 'replies').map((reply) => {
    const ref = reply['ref'];
    return [isRecord(ref) ? ref['text'] : undefined, reply['answerer']];
  });
}

describe('teamrig read replies (T6504)', () => {
  it('answers one JSON line with the envelope and every owed reply of the team, first due first', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    await holdReplies(kit);
    const answer = served(await kit.run(READ_REPLIES));
    assert.deepEqual([answer['interface'], answer['document'], answer['problems'], answer['cuts']], [INTERFACE_VERSION, 'replies', [], []]);
    assert.deepEqual(owedOf(answer), [
      ['gh:acme/web#9', 'alpha'],
      ['gh:acme/web#4', 'bravo'],
    ]);
    const [first] = rowsOf(answer, 'replies');
    const since = kit.clock.now() - HOUR;
    assert.deepEqual(
      [first?.['kind'], first?.['owner'], first?.['assignedTo'], first?.['active'], first?.['waitingSince'], first?.['due'], first?.['title']],
      ['bug', 'lead', 'alpha', false, new Date(since).toISOString(), new Date(since + 24 * HOUR).toISOString(), { text: 'Thread 9', source: 'outside' }],
    );
  });

  it('keeps the replies one session answers with --owner', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    await holdReplies(kit);
    assert.deepEqual(owedOf(served(await kit.run([...READ_REPLIES, '--owner', 'alpha']))), [['gh:acme/web#9', 'alpha']]);
    assert.deepEqual(owedOf(served(await kit.run([...READ_REPLIES, '--owner', 'lead']))), []);
  });

  it('serves no reply and says why while no sync has written the replies file', async () => {
    const answer = served(await new CliHarness().run(READ_REPLIES));
    assert.deepEqual(answer['replies'], []);
    assert.deepEqual(problemsOf(answer), ["app/state/replies.json: not written yet, as no sync has read the team's trackers; no reply is served"]);
  });

  it('reads the older file an upgrade left while the replies file is missing', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    await kit.files.write(OLDER_REPLIES, JSON.stringify({ v: 1, clocks: [{ repo: 'acme/web', ref: 'gh:acme/web#7', kind: 'bug', owner: 'lead', since: kit.clock.now() }] }));
    const answer = served(await kit.run(READ_REPLIES));
    assert.deepEqual([owedOf(answer), problemsOf(answer)], [[['gh:acme/web#7', 'lead']], []]);
  });

  it('says a damaged file serves no reply, a newer one asks for an update, and counts damaged rows', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    await kit.files.write(REPLIES, '{ not json');
    assert.deepEqual(problemsOf(served(await kit.run(READ_REPLIES))), ['app/state/replies.json: unreadable, so no reply is served; the next sync writes it again']);
    await kit.files.write(REPLIES, JSON.stringify({ v: 99, rows: [] }));
    assert.deepEqual(problemsOf(served(await kit.run(READ_REPLIES))), ['app/state/replies.json: from a newer teamrig, so no reply is served; update teamrig']);
    await holdReplies(kit, { ref: 'torn' });
    const answer = served(await kit.run(READ_REPLIES));
    assert.deepEqual([owedOf(answer).length, problemsOf(answer)], [2, ['app/state/replies.json: 1 damaged row(s) left out']]);
  });

  it('answers unchanged to a reader holding the revision, and moves it with the replies file', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    await holdReplies(kit);
    const held = String(served(await kit.run(READ_REPLIES))['revision']);
    assert.deepEqual(served(await kit.run([...READ_REPLIES, '--unless', `replies=${held}`])), { interface: INTERFACE_VERSION, document: 'replies', revision: held, unchanged: true });
    await holdReplies(kit, row(11, 'pull', 'lead', kit.clock.now()));
    assert.notEqual(String(served(await kit.run(READ_REPLIES))['revision']), held);
  });
});
