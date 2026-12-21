import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readEvents } from '../register/snapshot.ts';
import { TEST_OWNER_CARD_FLAGS } from '../testing/card.ts';
import { APP, CliHarness, EVENTS_PATH, TEAM } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

const STEP = join(APP, 'steps', 'grant-read.ps1');
const STEP_TEXT = 'Write-Host "granted"\n';
const SHORT = createHash('sha256').update(STEP_TEXT).digest('hex').slice(0, 8);

async function inboxOf(kit: CliHarness, session: string): Promise<string[]> {
  const read = await kit.run(['inbox', 'read', '--session', session]);
  return read.stdout.filter((line) => line.startsWith('- '));
}

/** A team whose T1, alpha's, waits on the owner's decision with a card; bravo is the security reviewer. */
async function asking(): Promise<CliHarness> {
  const kit = new CliHarness({ ...TEAM, roles: { lead: 'lead', securityReviewer: 'bravo' } });
  await kit.run(['add', '--title', 'Pick the pricing tier', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha']);
  const set = await kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'decision:owner', '--note', 'two options', ...TEST_OWNER_CARD_FLAGS, '--session', 'alpha']);
  assert.equal(set.code, EXIT.ok, set.stderr.join('\n'));
  await inboxOf(kit, 'alpha');
  return kit;
}

describe('runCli: update <id> --question .., a card edit (#3699)', () => {
  it("lets the lead edit the card, keeping the task waiting, and tells the task's owner who edited it", async () => {
    const kit = await asking();
    const edited = await kit.run(['update', 'T1', '--recommend', 'Basic, the cheaper launch, as sales asked', '--note', 'clearer pick', '--session', 'lead']);
    assert.equal(edited.code, EXIT.ok, edited.stderr.join('\n'));
    assert.match(edited.stdout[0] ?? '', /^UPDATED T1 .*waiting/);
    assert.deepEqual(await inboxOf(kit, 'alpha'), [
      `- 2030-01-08 10:00 UTC lead: lead edited T1's card: "Which pricing tier ships first" (clearer pick); the owner is asked from it now, and a set keeps it but for the parts it names`,
    ]);
    const shown = await kit.run(['show', 'T1', '--session', 'lead']);
    assert.match(shown.stdout.join('\n'), /Basic, the cheaper launch, as sales asked/);
  });

  it('refuses a peer, and a card flag beside a field or a --later, telling nobody', async () => {
    const kit = await asking();
    const peer = await kit.run(['update', 'T1', '--recommend', 'Pro', '--session', 'bravo']);
    assert.notEqual(peer.code, EXIT.ok);
    assert.match([...peer.stdout, ...peer.stderr].join('\n'), /only the owner \(alpha\) or the lead \(lead\) edits T1's card/);
    const mixed = await kit.run(['update', 'T1', '--recommend', 'Pro', '--title', 'Pick it', '--session', 'lead']);
    assert.notEqual(mixed.code, EXIT.ok);
    assert.match([...mixed.stdout, ...mixed.stderr].join('\n'), /a card edit gives the card flags and a --note alone: it takes no --title/);
    const later = await kit.run(['update', 'T1', '--later', '2030-01-09 09:00', '--recommend', 'Pro', '--note', 'n', '--session', 'lead']);
    assert.notEqual(later.code, EXIT.ok);
    assert.match([...later.stdout, ...later.stderr].join('\n'), /--later puts a card off with a --note alone: it takes no --recommend/);
    assert.deepEqual(await inboxOf(kit, 'alpha'), []);
  });

  it("lets the task's owner edit its own card through update, with no line to itself", async () => {
    const kit = await asking();
    const edited = await kit.run(['update', 'T1', '--recommend', 'Pro, for the bigger accounts', '--note', 'changed my mind', '--session', 'alpha']);
    assert.equal(edited.code, EXIT.ok, edited.stderr.join('\n'));
    assert.deepEqual(await inboxOf(kit, 'alpha'), []);
  });

  it('takes --security, alone or beside a card flag, and holds the marked card to the verdict as a set does', async () => {
    const kit = await asking();
    for (const extra of [[], ['--recommend', 'Pro, for the bigger accounts']]) {
      const early = await kit.run(['update', 'T1', '--security', ...extra, '--note', 'it touches a secret', '--session', 'lead']);
      assert.equal(early.code, EXIT.refused, extra.join(' '));
      assert.match(early.stdout[0] ?? '', /^REFUSED T1's card is marked --security and has no security verdict/);
    }
    assert.equal((await kit.run(['audit', 'T1', '--verdict', 'Pass: no secret reaches the log', '--session', 'bravo'])).code, EXIT.ok);
    const stale = await kit.run(['update', 'T1', '--security', '--recommend', 'Pro, for the bigger accounts', '--note', 'n', '--session', 'lead']);
    assert.equal(stale.code, EXIT.refused, 'a changed recommendation needs a new verdict');
    const marked = await kit.run(['update', 'T1', '--security', '--note', 'it touches a secret', '--session', 'lead']);
    assert.equal(marked.code, EXIT.ok, marked.stdout.join('\n'));
    const last = readEvents(kit.files.get(EVENTS_PATH) ?? '').events.at(-1);
    assert.ok(last?.type === 'update');
    assert.equal(last.card?.security, true);
  });

  it('takes --run, putting an audited hand step file on the card, and refuses a file no audit pins', async () => {
    const kit = await asking();
    await kit.files.write(STEP, STEP_TEXT);
    const unaudited = await kit.run(['update', 'T1', '--run', STEP, '--note', 'run this', '--session', 'lead']);
    assert.equal(unaudited.code, EXIT.refused);
    assert.match(unaudited.stdout[0] ?? '', /^REFUSED no audit on T1 pins /);
    assert.equal((await kit.run(['audit', 'T1', '--file', STEP, '--session', 'bravo'])).code, EXIT.ok);
    const handed = await kit.run(['update', 'T1', '--run', STEP, '--note', 'run this', '--session', 'lead']);
    assert.equal(handed.code, EXIT.ok, handed.stdout.join('\n'));
    const shown = (await kit.run(['show', 'T1'])).stdout.join('\n');
    assert.ok(shown.split('\n').includes(`  run: & '${STEP}'   (sha256 ${SHORT}, audited by bravo)`), shown);
  });
});
