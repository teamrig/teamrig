import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MS_PER_HOUR } from '../core/time.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { isCallId, RESULT_HOURS, resultsFolder, WriterResults } from './writer-results.ts';

const STATE = join('/', 'kit', 'teams', 'app', 'state');
const FOLDER = resultsFolder(STATE, 'alpha');

function store(): { readonly files: MemoryFiles; readonly clock: FakeClock; readonly results: WriterResults } {
  const files = new MemoryFiles();
  const clock = new FakeClock('2026-11-29T10:00:00Z');
  return { files, clock, results: new WriterResults(files, clock, FOLDER) };
}

describe('WriterResults', () => {
  it("keeps a result in the caller's own folder, by its call id, and reads it back", async () => {
    const { files, results } = store();
    await results.write('toolu_01Ab-9', { stdout: ['ADDED T7'], stderr: [], code: 0 });
    assert.equal(FOLDER, join(STATE, 'results', 'alpha'));
    assert.equal((await files.read(join(FOLDER, 'toolu_01Ab-9.json'))) !== undefined, true);
    assert.deepEqual(await results.read('toolu_01Ab-9'), { stdout: ['ADDED T7'], stderr: [], code: 0, at: Date.parse('2026-11-29T10:00:00Z') });
  });

  it("reads no other session's result and no id that leaves the folder (C6)", async () => {
    const { files, clock, results } = store();
    await new WriterResults(files, clock, resultsFolder(STATE, 'bravo')).write('call_1', { stdout: ['theirs'], stderr: [], code: 0 });
    assert.equal(await results.read('call_1'), undefined);
    for (const id of ['../bravo/call_1', 'a/b', 'a.b', '', 'x'.repeat(129)]) {
      assert.equal(isCallId(id), false, id);
      assert.equal(await results.read(id), undefined, id);
    }
    await assert.rejects(results.write('../bravo/call_2', { stdout: [], stderr: [], code: 0 }), /not a tool-call id/);
  });

  it('drops a result once it is too old, at read and at the next write', async () => {
    const { files, clock, results } = store();
    await results.write('call_old', { stdout: ['a'], stderr: [], code: 0 });
    clock.advance(RESULT_HOURS * MS_PER_HOUR - 1);
    assert.notEqual(await results.read('call_old'), undefined);
    clock.advance(1);
    assert.equal(await results.read('call_old'), undefined);
    await results.write('call_new', { stdout: ['b'], stderr: [], code: 2 });
    assert.equal((await files.read(join(FOLDER, 'call_old.json'))) !== undefined, false);
    assert.equal((await files.read(join(FOLDER, 'call_new.json'))) !== undefined, true);
  });

  it('reads a file that holds no result as none, and prunes it', async () => {
    const { files, results } = store();
    await files.write(join(FOLDER, 'call_bad.json'), '{"stdout":"not lines","code":0}');
    assert.equal(await results.read('call_bad'), undefined);
    await results.prune();
    assert.equal((await files.read(join(FOLDER, 'call_bad.json'))) !== undefined, false);
  });

  it('keeps only output and exit code, never the environment', async () => {
    const { files, results } = store();
    await results.write('call_env', { stdout: ['ok'], stderr: ['warn'], code: 1 });
    const text = (await files.read(join(FOLDER, 'call_env.json'))) ?? '';
    assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ['at', 'code', 'stderr', 'stdout']);
  });
});
