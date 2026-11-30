import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryFiles } from '../testing/memory-files.ts';
import { LINE_SAMPLE_FORMAT, type LineSample } from './line-sample.ts';
import { LINE_SAMPLES_ROLL_MS, LineSamples } from './line-samples.ts';

const PATH = 'C:/kit/delivery/line-samples.jsonl';
const ROLLED = 'C:/kit/delivery/line-samples.1.jsonl';
const START = Date.parse('2026-11-30T08:00:00.000Z');

function sampleAt(ms: number, waiting = 0): LineSample {
  return {
    v: LINE_SAMPLE_FORMAT,
    at: new Date(ms).toISOString(),
    running: { lock: false, heavy: 0, small: 0, ship: 0 },
    caps: { heavy: 2, small: 4 },
    waiting,
    causes: waiting === 0 ? {} : { memory: waiting },
  };
}

function linesOf(text: string | undefined): number {
  return (text ?? '').split('\n').filter((line) => line !== '').length;
}

describe('LineSamples', () => {
  it('appends each sample as one line and reads them back oldest first', async () => {
    const files = new MemoryFiles();
    const samples = new LineSamples(files, PATH, ROLLED);

    await samples.add(sampleAt(START, 1));
    await samples.add(sampleAt(START + 60_000, 2));

    assert.deepEqual(await samples.read(), [sampleAt(START, 1), sampleAt(START + 60_000, 2)]);
    assert.equal(files.get(ROLLED), undefined);
  });

  it('keeps one file until its first sample is a day older, then rolls it and drops the last rolled one', async () => {
    const files = new MemoryFiles({ [ROLLED]: `${JSON.stringify(sampleAt(START - LINE_SAMPLES_ROLL_MS))}\n` });
    const samples = new LineSamples(files, PATH, ROLLED);

    await samples.add(sampleAt(START));
    await samples.add(sampleAt(START + LINE_SAMPLES_ROLL_MS - 1));
    assert.equal(linesOf(files.get(PATH)), 2);

    await samples.add(sampleAt(START + LINE_SAMPLES_ROLL_MS));

    assert.equal(linesOf(files.get(ROLLED)), 2);
    assert.deepEqual(await samples.read(), [sampleAt(START), sampleAt(START + LINE_SAMPLES_ROLL_MS - 1), sampleAt(START + LINE_SAMPLES_ROLL_MS)]);
  });

  it('rolls a file whose first line is no sample, which would otherwise never roll', async () => {
    const files = new MemoryFiles({ [PATH]: `hand edit\n${JSON.stringify(sampleAt(START))}\n` });
    const samples = new LineSamples(files, PATH, ROLLED);

    await samples.add(sampleAt(START + 60_000));

    assert.equal(files.get(PATH), `${JSON.stringify(sampleAt(START + 60_000))}\n`);
    assert.deepEqual(await samples.read(), [sampleAt(START), sampleAt(START + 60_000)]);
  });

  it('skips a cut last line and a line of another format when reading', async () => {
    const whole = JSON.stringify(sampleAt(START));
    const files = new MemoryFiles({ [PATH]: `${whole}\n${JSON.stringify({ ...sampleAt(START + 1), v: 2 })}\n${whole.slice(0, 20)}` });
    const samples = new LineSamples(files, PATH, ROLLED);

    assert.deepEqual(await samples.read(), [sampleAt(START)]);
  });
});
