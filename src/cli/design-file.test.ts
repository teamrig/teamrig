import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CliHarness } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

const ADD = ['add', '--title', 'Design the login gate', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha'];

describe('runCli: update --design-file, the file a design task is in (T7206)', () => {
  it("lets the task's owner name it with --type design in the same update, which list prints, and none clears it", async () => {
    const kit = new CliHarness();
    await kit.run(ADD);
    const named = await kit.run(['update', 'T1', '--type', 'design', '--design-file', 'docs/designs/login.md', '--session', 'alpha']);
    assert.equal(named.code, EXIT.ok, named.stdout.join('\n'));
    const listed = (await kit.run(['list', '--all', '--session', 'alpha'])).stdout.join('\n');
    assert.match(listed, /^T1 .*, design file docs\/designs\/login\.md \| Design the login gate/m);

    const cleared = await kit.run(['update', 'T1', '--design-file', 'none', '--session', 'alpha']);
    assert.equal(cleared.code, EXIT.ok, cleared.stdout.join('\n'));
    const shown = (await kit.run(['show', 'T1', '--session', 'alpha'])).stdout.join('\n');
    assert.doesNotMatch(shown.split('\n')[0] ?? '', /design file/);
    assert.match(shown, /alpha update .*designFile=docs\/designs\/login\.md/);
    assert.match(shown, /alpha update designFile=none/);
  });

  it('refuses it on a task that is no design, from the lead on a task it does not own, and on two lines, writing nothing', async () => {
    const kit = new CliHarness();
    await kit.run(ADD);
    const plain = await kit.run(['update', 'T1', '--design-file', 'design.md', '--session', 'alpha']);
    assert.equal(plain.code, EXIT.refused);
    assert.match(plain.stdout.join('\n'), /^REFUSED .*T1 is no design task/m);
    await kit.run(['update', 'T1', '--type', 'design', '--session', 'alpha']);
    const byLead = await kit.run(['update', 'T1', '--design-file', 'design.md', '--session', 'lead']);
    assert.equal(byLead.code, EXIT.refused);
    assert.match(byLead.stdout.join('\n'), /asked: designFile/);
    const split = await kit.run(['update', 'T1', '--design-file', 'a.md\nb.md', '--session', 'alpha']);
    assert.equal(split.code, EXIT.usage);
    const shown = (await kit.run(['show', 'T1', '--session', 'alpha'])).stdout.join('\n');
    assert.doesNotMatch(shown, /designFile=/);
  });
});
