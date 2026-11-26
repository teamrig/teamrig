import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CliHarness } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

const ADD = ['add', '--title', 'Ship the login feature', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha'];

describe('runCli: add and update --level, a feature grouping the tasks it is planned after (T5201)', () => {
  it('adds a feature, which list and show print, and update --level none makes it a plain task again', async () => {
    const kit = new CliHarness();
    const added = await kit.run([...ADD, '--level', 'feature']);
    assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
    const listed = (await kit.run(['list', '--all', '--session', 'alpha'])).stdout.join('\n');
    assert.match(listed, /^T1 open, .*p2, feature, owner alpha.* \| Ship the login feature/m);

    const cleared = await kit.run(['update', 'T1', '--level', 'none', '--session', 'alpha']);
    assert.equal(cleared.code, EXIT.ok, cleared.stdout.join('\n'));
    const shown = (await kit.run(['show', 'T1', '--session', 'alpha'])).stdout.join('\n');
    assert.doesNotMatch(shown.split('\n')[0] ?? '', /, feature,/);
    assert.match(shown, /level=feature/);
    assert.match(shown, /alpha update level=none/);
  });

  it('lets the lead make another session\'s task a feature, and refuses a peer, writing nothing', async () => {
    const kit = new CliHarness();
    await kit.run(ADD);
    const byPeer = await kit.run(['update', 'T1', '--level', 'feature', '--session', 'bravo']);
    assert.equal(byPeer.code, EXIT.refused);
    assert.doesNotMatch((await kit.run(['show', 'T1', '--session', 'alpha'])).stdout.join('\n'), /level/);
    const byLead = await kit.run(['update', 'T1', '--level', 'feature', '--session', 'lead']);
    assert.equal(byLead.code, EXIT.ok, byLead.stdout.join('\n'));
    assert.match((await kit.run(['show', 'T1', '--session', 'alpha'])).stdout.join('\n'), /lead update level=feature/);
  });

  it('refuses a level it does not know as a usage error, on add and on update', async () => {
    const kit = new CliHarness();
    const onAdd = await kit.run([...ADD, '--level', 'epic']);
    assert.equal(onAdd.code, EXIT.usage);
    assert.match(onAdd.stderr.join('\n'), /--level "epic" is not feature/);
    await kit.run(ADD);
    const onUpdate = await kit.run(['update', 'T1', '--level', 'Feature', '--session', 'alpha']);
    assert.equal(onUpdate.code, EXIT.usage);
    assert.match(onUpdate.stderr.join('\n'), /--level "Feature" is not feature/);
  });
});
