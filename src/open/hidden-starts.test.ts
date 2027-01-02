import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeProcesses } from '../testing/fake-processes.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { fieldPaths } from '../testing/field-paths.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { HIDDEN_START_FORMAT, HIDDEN_START_KEEP_MS, hiddenStartsDir, readHiddenStarts, recordingHiddenStarts, startedWords } from './hidden-starts.ts';
import type { HiddenRequest, StartOutcome } from './processes.ts';

const KIT = join('/', 'kit');
const DIR = hiddenStartsDir(KIT);
const SCRIPT = join('/', 'kit', 'main.js');
const NOW = '2030-01-08T10:00:00.000Z';
const REQUEST: HiddenRequest = { command: 'node', args: [SCRIPT, 'restart', 'alpha', '--team', 'app'], cwd: '/', env: {} };
const RECORD = join(DIR, 'one.json');

/** Processes whose hidden start shows `during` the files as they are while it is under way, then ends as told. */
class WatchedProcesses extends FakeProcesses {
  private readonly during: () => Promise<StartOutcome>;

  constructor(during: () => Promise<StartOutcome>) {
    super();
    this.during = during;
  }

  override async startHidden(request: HiddenRequest): Promise<StartOutcome> {
    await super.startHidden(request);
    return this.during();
  }
}

const STARTED: StartOutcome = { kind: 'started', end: 'spawned' };

describe('recordingHiddenStarts (T7981)', () => {
  it('keeps a record of the start only while it is under way', async () => {
    const files = new MemoryFiles();
    let during: string | undefined;
    const inner = new WatchedProcesses(async () => {
      during = files.get(RECORD);
      return STARTED;
    });
    const processes = recordingHiddenStarts(inner, { files, kitHome: KIT, clock: new FakeClock(NOW), script: SCRIPT, newId: () => 'one' });
    assert.deepEqual(await processes.startHidden(REQUEST), STARTED);
    assert.deepEqual(inner.hidden, [REQUEST]);
    const record: unknown = JSON.parse(during ?? '');
    assert.deepEqual(record, { v: HIDDEN_START_FORMAT, at: NOW, what: 'teamrig restart alpha' });
    assert.deepEqual({ [HIDDEN_START_FORMAT]: fieldPaths(record) }, { 1: ['at', 'v', 'what'] });
    assert.deepEqual(files.paths(), []);
  });

  it('removes the record of a start that throws, and passes its error on', async () => {
    const files = new MemoryFiles();
    const inner = new WatchedProcesses(() => Promise.reject(new Error('no launcher')));
    const processes = recordingHiddenStarts(inner, { files, kitHome: KIT, clock: new FakeClock(NOW), script: SCRIPT, newId: () => 'one' });
    await assert.rejects(processes.startHidden(REQUEST), /no launcher/);
    assert.deepEqual(files.paths(), []);
  });

  it('starts the program all the same when its record can be neither written nor removed', async () => {
    const files = new FaultyFiles(new MemoryFiles()).fail('write', RECORD, systemError('EACCES')).fail('remove', RECORD, systemError('EACCES')).fail('list', DIR, systemError('EACCES'));
    const inner = new FakeProcesses();
    const processes = recordingHiddenStarts(inner, { files, kitHome: KIT, clock: new FakeClock(NOW), script: SCRIPT, newId: () => 'one' });
    assert.deepEqual(await processes.startHidden(REQUEST), STARTED);
    assert.deepEqual(inner.hidden, [REQUEST]);
  });

  it('removes what is left of a start past its keep time, a damaged record too, and keeps a newer one', async () => {
    const clock = new FakeClock(NOW);
    const files = new MemoryFiles({}, clock);
    await files.write(join(DIR, 'old.json'), 'torn');
    clock.advance(HIDDEN_START_KEEP_MS);
    await files.write(join(DIR, 'newer.json'), 'torn');
    clock.advance(1);
    await recordingHiddenStarts(new FakeProcesses(), { files, kitHome: KIT, clock, script: SCRIPT, newId: () => 'one' }).startHidden(REQUEST);
    assert.deepEqual(await files.list(DIR), ['newer.json']);
  });

  it('hands every other start and run on as it is', async () => {
    const inner = new FakeProcesses();
    const files = new MemoryFiles();
    const processes = recordingHiddenStarts(inner, { files, kitHome: KIT, clock: new FakeClock(NOW), script: SCRIPT, newId: () => 'one' });
    await processes.start({ ...REQUEST, mode: 'exit' });
    await processes.run(REQUEST);
    await processes.runHidden(REQUEST);
    assert.deepEqual([inner.started.length, inner.ran, inner.ranHidden, inner.hidden], [1, [REQUEST], [REQUEST], []]);
  });
});

describe('startedWords', () => {
  it("names teamrig's command up to its first flag", () => {
    assert.equal(startedWords({ command: 'node', args: [SCRIPT, 'kit', 'sweep', '--yes'] }, SCRIPT), 'teamrig kit sweep');
    assert.equal(startedWords({ command: 'node', args: [SCRIPT, 'issue', 'watch'] }, SCRIPT), 'teamrig issue watch');
  });

  it('names another program alone, never its arguments', () => {
    assert.equal(startedWords({ command: join('/', 'usr', 'bin', 'notify-send'), args: ['--', 'a private title'] }, SCRIPT), 'notify-send');
  });
});

describe('readHiddenStarts', () => {
  it('reads the records oldest first, without a damaged, half-written or newer one', async () => {
    const record = (at: string, what: string, v = HIDDEN_START_FORMAT): string => `${JSON.stringify({ v, at, what })}\n`;
    const files = new MemoryFiles({
      [join(DIR, 'a.json')]: record('2030-01-08T09:00:00.000Z', 'teamrig issue watch'),
      [join(DIR, 'b.json')]: record('2030-01-08T08:00:00.000Z', 'teamrig restart alpha'),
      [join(DIR, 'c.json')]: 'torn',
      [join(DIR, 'd.json')]: record(NOW, 'later', HIDDEN_START_FORMAT + 1),
      [join(DIR, 'e.json.tmp')]: record(NOW, 'half written'),
    });
    assert.deepEqual(await readHiddenStarts(files, KIT), [
      { name: 'b.json', what: 'teamrig restart alpha', at: Date.parse('2030-01-08T08:00:00.000Z') },
      { name: 'a.json', what: 'teamrig issue watch', at: Date.parse('2030-01-08T09:00:00.000Z') },
    ]);
    assert.deepEqual(await readHiddenStarts(new MemoryFiles(), KIT), []);
  });
});
