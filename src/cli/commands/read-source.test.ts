import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { layoutPaths } from '../../register/layout.ts';
import { CliHarness, TEAM_HOME } from '../../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../../testing/faulty-files.ts';
import { MemoryFiles } from '../../testing/memory-files.ts';
import type { CliRuntime } from '../runtime.ts';
import { eventsSinceOf, ScopeInputs, taskEventsOf, wholeHistoryOf, workingSetOf, type ServedFolder } from './read-source.ts';

class FailingReadFiles extends MemoryFiles {
  private readonly error: Error;
  constructor(error: Error) {
    super();
    this.error = error;
  }
  override read(): Promise<string | undefined> {
    return Promise.reject(this.error);
  }
}

function failingReadRuntime(error: Error): CliRuntime {
  const base = new CliHarness().runtime();
  return { ...base, files: new FailingReadFiles(error) };
}

describe('read-source unexpected error propagation', () => {
  const folder: ServedFolder = { team: 'app', home: TEAM_HOME };
  const layout = layoutPaths(join(TEAM_HOME, 'state', 'events.jsonl'));

  it('rethrows non-MissingSegmentError failures from workingSetOf, taskEventsOf, wholeHistoryOf, and eventsSinceOf', async () => {
    const boom = new Error('disk I/O failure');
    const runtime = failingReadRuntime(boom);

    await assert.rejects(() => workingSetOf(runtime, folder, layout), (err) => err === boom);
    await assert.rejects(() => taskEventsOf(runtime, folder, layout, 'T1'), (err) => err === boom);
    await assert.rejects(() => wholeHistoryOf(runtime, folder, layout), (err) => err === boom);
    await assert.rejects(() => eventsSinceOf(runtime, folder, layout, 0), (err) => err === boom);
  });
});

describe('ScopeInputs', () => {
  it('tracks read files and listed folders, detects stamp/listing moves and stamp/list errors, and passes other operations through', async () => {
    const base = new MemoryFiles({ '/team/config.json': '{}', '/team/head.txt': 'abc', '/team/tail.txt': 'xyz' });
    const files = new FaultyFiles(base);
    const inputs = new ScopeInputs(files);
    const tracker = inputs.tracker();

    assert.equal(await tracker.read('/team/config.json'), '{}');
    assert.equal(await tracker.read('/team/config.json'), '{}');
    assert.equal(await tracker.readHead('/team/head.txt', 2), 'ab');
    assert.equal(await tracker.readTail('/team/tail.txt', 2), 'yz');
    assert.deepEqual(await tracker.list('/team'), ['config.json', 'head.txt', 'tail.txt']);
    assert.deepEqual(await tracker.list('/team'), ['config.json', 'head.txt', 'tail.txt']);
    assert.equal(await inputs.moved(), false);

    // Non-tracking pass-through methods delegate to inner Files.
    await tracker.makeFolder('/other/sub');
    await tracker.write('/other/sub/a.txt', 'one');
    await tracker.append('/other/sub/a.txt', 'two');
    assert.equal(await tracker.createExclusive('/other/sub/b.txt', 'x'), true);
    assert.ok((await tracker.stamp('/other/sub/a.txt')) !== undefined);
    assert.ok((await tracker.modifiedAt('/other/sub/a.txt')) !== undefined);
    assert.equal(await tracker.size('/other/sub/a.txt'), 6);
    assert.ok((await tracker.realPath('/other/sub/a.txt')) !== undefined);
    assert.equal(await tracker.isPlainFile('/other/sub/a.txt'), true);
    assert.equal(await tracker.move('/other/sub/b.txt', '/other/sub/c.txt'), true);
    assert.equal(await tracker.remove('/other/sub/c.txt'), true);
    assert.equal(await tracker.remove('/other/sub/a.txt'), true);
    assert.equal(await tracker.removeFolder('/other/sub'), true);
    assert.equal(await inputs.moved(), false);

    // Stamp error on a tracked file counts as moved.
    files.fail('stamp', '/team/config.json', systemError('EACCES'));
    assert.equal(await inputs.moved(), true);
    files.mend('stamp', '/team/config.json');
    assert.equal(await inputs.moved(), false);

    // List error on a tracked directory counts as moved.
    files.fail('list', '/team', systemError('EACCES'));
    assert.equal(await inputs.moved(), true);
    files.mend('list', '/team');
    assert.equal(await inputs.moved(), false);

    // Adding a file to a tracked folder moves the listing.
    await base.write('/team/new.json', '{}');
    assert.equal(await inputs.moved(), true);
    await base.remove('/team/new.json');
    assert.equal(await inputs.moved(), false);

    // Editing a tracked file moves its stamp.
    await base.write('/team/config.json', '{"a":1}');
    assert.equal(await inputs.moved(), true);
  });
});
