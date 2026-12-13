import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { layoutPaths } from '../../register/layout.ts';
import { CliHarness, TEAM_HOME } from '../../testing/cli-harness.ts';
import { MemoryFiles } from '../../testing/memory-files.ts';
import type { CliRuntime } from '../runtime.ts';
import { eventsSinceOf, taskEventsOf, wholeHistoryOf, workingSetOf, type ServedFolder } from './read-source.ts';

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
