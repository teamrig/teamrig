import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Files } from '../core/files.ts';
import type { OverlayView } from '../overlay/overlay-terminal.ts';
import { CliHarness, EVENTS_PATH } from '../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { openKit, teamZone } from './kit.ts';
import { registerOverlayView } from './overlay-view.ts';

async function viewOf(harness: CliHarness, id: string, files: Files = harness.files): Promise<OverlayView> {
  const runtime = harness.runtime({ files });
  const kit = await openKit(runtime, 'app');
  if (kit.load.status !== 'loaded') {
    throw new Error('the team config did not load');
  }
  return registerOverlayView(runtime, kit.paths, kit.load.config, id, teamZone(kit.load.config, runtime));
}

describe('registerOverlayView', () => {
  it("shows the session's own tasks in their sections, read afresh at each open", async () => {
    const harness = new CliHarness();
    const add = async (title: string, session: string): Promise<void> => {
      const added = await harness.run(['add', '--title', title, '--description', 'what and why', '--priority', 'p1', '--owner', session, '--session', 'lead']);
      assert.equal(added.code, 0, added.stderr.join('\n'));
    };
    await add('First of alpha', 'alpha');
    await add('Of bravo', 'bravo');
    const view = await viewOf(harness, 'alpha');

    const first = await view.read();
    assert.equal(first.title, 'teamrig · alpha');
    assert.equal(first.notice, undefined);
    assert.deepEqual(
      first.sections.map(({ heading }) => heading),
      ['Working on', 'Waiting', 'Up next'],
    );
    assert.deepEqual(first.sections[2]?.rows.map((row) => row.replace(/^T\d+ /, '')), ['p1 First of alpha']);

    await add('Second of alpha', 'alpha');
    const second = await view.read();
    assert.equal(second.sections[2]?.rows.length, 2);
  });

  it('answers a notice naming the list command when the register cannot be read, never a throw', async () => {
    const harness = new CliHarness();
    const view = await viewOf(harness, 'alpha', new FaultyFiles(harness.files).fail('read', EVENTS_PATH, systemError('EACCES')));

    const content = await view.read();
    assert.deepEqual(content.sections, []);
    assert.match(content.notice ?? '', /^teamrig could not read the register \(.+\); run `teamrig list --session alpha`\.$/);
  });
});
