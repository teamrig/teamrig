import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { CPU_PASS_MS, CpuWaitFile } from './cpu-wait-file.ts';

const PATH = '/kit/host.lock.cpu-wait';
const NOW = Date.parse('2030-01-08T10:00:00Z');
const BOUND_MS = 5 * 60_000;

function world(files: MemoryFiles = new MemoryFiles()): { readonly files: MemoryFiles; readonly clock: FakeClock; readonly wait: CpuWaitFile } {
  const clock = new FakeClock(NOW);
  return { files, clock, wait: new CpuWaitFile(PATH, { files, clock }) };
}

describe('CpuWaitFile (T7734)', () => {
  it('gives the start of the wait until its bound and the pass after it are over', async () => {
    const { clock, wait } = world();
    await wait.begin(NOW);
    clock.advance(BOUND_MS + CPU_PASS_MS - 1);
    const last = await wait.since(BOUND_MS);
    clock.advance(1);
    assert.deepEqual([CPU_PASS_MS, last, await wait.since(BOUND_MS)], [30 * 60_000, NOW, undefined]);
  });

  it('gives none once the wait ended', async () => {
    const { files, wait } = world();
    await wait.begin(NOW);
    await wait.end();
    assert.deepEqual([await wait.since(BOUND_MS), files.get(PATH)], [undefined, undefined]);
  });

  for (const [label, text] of [
    ['is no JSON', '{'],
    ['holds no start', '{}'],
    ['holds a start that is no time', '{"since":"soon"}'],
    ['starts ahead of now', '{"since":"2030-01-08T10:00:01.000Z"}'],
  ] as const) {
    it(`reads a file that ${label} as no wait`, async () => {
      assert.equal(await world(new MemoryFiles({ [PATH]: text })).wait.since(BOUND_MS), undefined);
    });
  }

  it('fails no step when the host refuses the read, the write or the removal', async () => {
    const refuse = async (): Promise<never> => {
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    };
    const files = Object.assign(new MemoryFiles(), { read: refuse, write: refuse, remove: refuse });
    const { wait } = world(files);
    await wait.begin(NOW);
    await wait.end();
    assert.equal(await wait.since(BOUND_MS), undefined);
  });
});
