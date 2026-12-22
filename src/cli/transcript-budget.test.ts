import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostSource } from '../composition/host-ports.ts';
import type { ProgramRequest, ProgramRunner, ProgramResult } from '../core/program-runner.ts';
import { listArgs, opencodeTranscriptFiles } from '../adapters/hosts/opencode/transcript-files.ts';
import { CliHarness, type CliResult } from '../testing/cli-harness.ts';
import { SHIPPED_HOST } from '../testing/host.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';

function ok(result: CliResult): readonly string[] {
  assert.equal(result.code, 0, [...result.stdout, ...result.stderr].join('\n'));
  return result.stdout;
}

function opencodeExportText(id: string, updated: number): string {
  return JSON.stringify({
    info: { id, title: 'alpha', time: { created: updated - 1000, updated }, location: { directory: '/project/app' } },
    messages: [
      { id: `${id}-user`, time: { created: updated - 500 }, type: 'user', text: 'hello', files: [] },
      {
        id: `${id}-reply`,
        time: { created: updated - 400, completed: updated - 390 },
        type: 'assistant',
        model: { id: 'model-one', providerID: 'opencode', variant: 'default' },
        content: [{ type: 'text', text: 'answer' }],
        finish: 'stop',
        cost: 0,
        tokens: { input: 1000, output: 5, reasoning: 2, cache: { read: 100, write: 10 } },
      },
    ],
  });
}

describe('a budget read over OpenCode transcript handles', () => {
  it('starts one session list and one export per changed session', async () => {
    const updated = Date.parse('2030-01-08T09:30:00.000Z');
    const ids = ['ses_budgeta', 'ses_budgetb', 'ses_budgetc'];
    const requests: ProgramRequest[] = [];
    const exited = (stdout: string): ProgramResult => ({ end: { kind: 'exited', code: 0 }, stdout, stderr: '' });
    const run: ProgramRunner = async (request) => {
      requests.push(request);
      if (request.program !== 'opencode') {
        throw new Error(`unexpected program ${request.program}`);
      }
      if (JSON.stringify(request.args) === JSON.stringify(listArgs())) {
        return exited(
          JSON.stringify(ids.map((id) => ({ id, updated, created: updated - 1000, projectId: 'project-1', directory: '/project/app' }))),
        );
      }
      if (request.args[0] === 'session' && request.args[1] === 'export') {
        const id = request.args[2] ?? '';
        return ids.includes(id) ? exited(opencodeExportText(id, updated)) : { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gone' };
      }
      throw new Error(`unexpected args ${request.args.join(' ')}`);
    };
    // The host source builds the adapter on every lookup, as the real one does, so the shared read state is counted.
    const host: HostSource = (given) => ({ ...SHIPPED_HOST(given), transcriptFiles: opencodeTranscriptFiles({ run, platform: 'linux' }) });
    const kit = new CliHarness();
    ok(await kit.run(['budget'], { host, program: run, platform: 'linux', transcripts: new MemoryTranscripts() }));
    const lists = requests.filter((request) => JSON.stringify(request.args) === JSON.stringify(listArgs()));
    const exports = requests.filter((request) => request.args[0] === 'session' && request.args[1] === 'export');
    assert.equal(lists.length, 1, 'one session list run for the whole budget read');
    assert.equal(exports.length, ids.length, 'one export per changed session');
  });
});
