import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MS_PER_HOUR } from '../core/time.ts';
import { RESULT_HOURS, resultsFolder, WriterResults } from '../hooks/writer-results.ts';
import { CliHarness, TEAM_HOME, type RunOptions } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

const AS_ALPHA: RunOptions = { env: { TEAMRIG_SESSION: 'alpha' } };
const STATE = join(TEAM_HOME, 'state');

function store(kit: CliHarness, session: string): WriterResults {
  return new WriterResults(kit.files, kit.clock, resultsFolder(STATE, session));
}

describe('result <id>: a sandbox writer run read back (T6012, C6)', () => {
  it("prints the stored output on each stream and ends with the run's own exit code", async () => {
    const kit = new CliHarness();
    await store(kit, 'alpha').write('toolu_01Ab', { stdout: ['added T7', 'second line'], stderr: ['a warning'], code: EXIT.refused });
    const shown = await kit.run(['result', 'toolu_01Ab'], AS_ALPHA);
    assert.deepEqual([shown.code, shown.stdout, shown.stderr], [EXIT.refused, ['added T7', 'second line'], ['a warning']]);
  });

  it("never reads another session's result", async () => {
    const kit = new CliHarness();
    await store(kit, 'bravo').write('call_9x', { stdout: ['secret'], stderr: [], code: EXIT.ok });
    const shown = await kit.run(['result', 'call_9x'], AS_ALPHA);
    assert.equal(shown.code, EXIT.refused);
    assert.match(shown.stdout[0] ?? '', /^REFUSED no result call_9x for alpha/);
    assert.equal(shown.stdout.includes('secret'), false);
  });

  it('refuses a result past its hours, and an id never stored', async () => {
    const kit = new CliHarness();
    await store(kit, 'alpha').write('call_old', { stdout: ['old'], stderr: [], code: EXIT.ok });
    kit.clock.advance(RESULT_HOURS * MS_PER_HOUR);
    assert.equal((await kit.run(['result', 'call_old'], AS_ALPHA)).code, EXIT.refused);
    assert.equal((await kit.run(['result', 'call_none'], AS_ALPHA)).code, EXIT.refused);
  });

  it('refuses a word that is no tool-call id before reading any file, and a call naming no session', async () => {
    const kit = new CliHarness();
    const path = await kit.run(['result', '../bravo/call_9x'], AS_ALPHA);
    assert.equal(path.code, EXIT.usage);
    assert.match(path.stderr[0] ?? '', /is not a tool-call id/);
    assert.equal((await kit.run(['result'], AS_ALPHA)).code, EXIT.usage);
    assert.equal((await kit.run(['result', 'call_9x'], { env: {} })).code, EXIT.usage);
  });
});
