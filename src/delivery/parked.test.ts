import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { fieldPaths } from '../testing/field-paths.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { claimParked, formatParked, hasParked, park, parkedAfter, PARKED_AFTER_FORMAT, PARKED_FORMAT, parkedDirOf, parkedPathOf, parseParked, type ParkedStep } from './parked.ts';

const DETACHED = resolve('/', 'deploys', 'detached');
const DIR = parkedDirOf(DETACHED);
const STEP: ParkedStep = {
  v: PARKED_FORMAT,
  id: '20300108-100000-4242',
  team: 'app',
  session: 'alpha',
  what: 'build api',
  log: join(DETACHED, '20300108-100000-4242.log'),
  argv: ['queue', '--detached-run', '20300108-100000-4242', '--session', 'alpha', '--what', 'build api', '--', 'npm', 'run', 'build'],
  cwd: resolve('/', 'work', 'api'),
  env: { PATH: '/usr/bin', TEAMRIG_SESSION: 'alpha' },
  parkedAt: '2030-01-08T10:00:00.000Z',
};
const LATER: ParkedStep = { ...STEP, id: '20300108-100500-4343', what: 'test api', parkedAt: '2030-01-08T10:05:00.000Z' };
const AFTER: ParkedStep = { ...STEP, v: PARKED_AFTER_FORMAT, id: '20300108-101000-4444', what: 'push api', parkedAt: '2030-01-08T10:10:00.000Z', after: STEP.id };

describe('the parked step', () => {
  it('reads back what it wrote, in the parked folder of the detached folder', () => {
    assert.deepEqual(parseParked(formatParked(STEP)), STEP);
    assert.equal(parkedPathOf(DIR, STEP.id), join(DETACHED, 'parked', '20300108-100000-4242.parked.json'));
  });

  it('writes the fields of format 1: a field added is a new format (CONTRIBUTING, Stored files)', () => {
    const written: unknown = JSON.parse(formatParked(STEP));
    assert.deepEqual(fieldPaths(written), ['argv[]', 'cwd', 'env.PATH', 'env.TEAMRIG_SESSION', 'id', 'log', 'parkedAt', 'session', 'team', 'v', 'what']);
  });

  it('writes format 2 only for a step queued after a run, and reads it back', () => {
    assert.deepEqual(parseParked(formatParked(AFTER)), AFTER);
    const written: unknown = JSON.parse(formatParked(AFTER));
    assert.deepEqual(fieldPaths(written), ['after', 'argv[]', 'cwd', 'env.PATH', 'env.TEAMRIG_SESSION', 'id', 'log', 'parkedAt', 'session', 'team', 'v', 'what']);
  });

  it('reads no step from format 1 naming a run to follow, nor format 2 naming none', () => {
    assert.equal(parseParked(JSON.stringify({ ...STEP, after: STEP.id })), undefined);
    assert.equal(parseParked(JSON.stringify({ ...AFTER, after: undefined })), undefined);
    assert.equal(parseParked(JSON.stringify({ ...AFTER, after: 7 })), undefined);
  });

  it('reads back a quiet step in format 3, waiting for a run or for none, so an older teamrig leaves it to a newer one', () => {
    const quiet: unknown = { ...STEP, v: 3, quiet: true };
    const following: unknown = { ...AFTER, v: 3, quiet: true };
    assert.deepEqual([parseParked(JSON.stringify(quiet)), parseParked(JSON.stringify(following))], [quiet, following]);
  });

  it('writes a loud step byte for byte as before', () => {
    const fields = `"id":"${STEP.id}","team":"app","session":"alpha","what":"build api","log":${JSON.stringify(STEP.log)},"argv":${JSON.stringify(STEP.argv)},"cwd":${JSON.stringify(STEP.cwd)},"env":${JSON.stringify(STEP.env)},"parkedAt":"${STEP.parkedAt}"`;
    assert.equal(formatParked(STEP), `{"v":1,${fields}}\n`);
  });

  it('reads no step from format 3 that is not quiet, a quiet one of format 1 or 2, a run to follow that is no text, or a format past it', () => {
    const quiet = { ...STEP, v: 3, quiet: true };
    for (const damaged of [{ ...STEP, v: 3 }, { ...quiet, quiet: 'yes' }, { ...quiet, v: 1 }, { ...AFTER, quiet: true }, { ...quiet, after: 7 }, { ...quiet, v: 4 }]) {
      assert.equal(parseParked(JSON.stringify(damaged)), undefined, JSON.stringify(damaged));
    }
  });

  it('reads no step from a torn file, another format, a missing field or an env value that is not text', () => {
    assert.equal(parseParked('{"v":1,'), undefined);
    assert.equal(parseParked(JSON.stringify({ ...STEP, v: 2 })), undefined);
    assert.equal(parseParked(JSON.stringify({ ...STEP, cwd: undefined })), undefined);
    assert.equal(parseParked(JSON.stringify({ ...STEP, argv: ['queue', 7] })), undefined);
    assert.equal(parseParked(JSON.stringify({ ...STEP, env: { PATH: 7 } })), undefined);
  });
});

describe('parking and claiming', () => {
  it('claims every parked step once, oldest first, and leaves the folder empty', async () => {
    const files = new MemoryFiles();
    await park(files, DIR, LATER);
    await park(files, DIR, STEP);
    assert.equal(await hasParked(files, DIR), true);
    const claimed = await claimParked(files, DIR);
    assert.deepEqual(claimed, { steps: [STEP, LATER], unreadable: [], held: 0 });
    assert.equal(await hasParked(files, DIR), false);
    assert.deepEqual(await claimParked(files, DIR), { steps: [], unreadable: [], held: 0 });
  });

  it('takes no step another claim removed first', async () => {
    const files = new MemoryFiles();
    await park(files, DIR, STEP);
    const racing = {
      list: (dir: string) => files.list(dir),
      read: (path: string) => files.read(path),
      // The other dispatcher's removal lands between this one's read and its own removal.
      remove: async (path: string) => (await files.remove(path)) && (await files.remove(path)),
    };
    assert.deepEqual(await claimParked(racing, DIR), { steps: [], unreadable: [], held: 0 });
  });

  it('writes the claim before it removes the parked file, so the step is always named by one of them (T7748)', async () => {
    const files = new MemoryFiles();
    await park(files, DIR, STEP);
    const claimPath = join(DETACHED, 'claims', `${STEP.id}.claim.json`);
    const seen: (string | undefined)[] = [];
    const hold = async (step: ParkedStep): Promise<string> => {
      seen.push(await files.read(parkedPathOf(DIR, step.id)));
      await files.write(claimPath, step.id);
      return claimPath;
    };
    assert.deepEqual(await claimParked(files, DIR, undefined, hold), { steps: [STEP], unreadable: [], held: 0 });
    assert.deepEqual(seen, [formatParked(STEP)]);
    assert.equal(await files.read(claimPath), STEP.id);
  });

  it('removes its own claim again when another claim removed the parked file first (T7748)', async () => {
    const files = new MemoryFiles();
    await park(files, DIR, STEP);
    const claimPath = join(DETACHED, 'claims', `${STEP.id}.claim.json`);
    const racing = {
      list: (dir: string) => files.list(dir),
      read: (path: string) => files.read(path),
      remove: async (path: string) => (path === claimPath ? await files.remove(path) : (await files.remove(path)) && (await files.remove(path))),
    };
    const hold = async (): Promise<string> => {
      await files.write(claimPath, STEP.id);
      return claimPath;
    };
    assert.deepEqual(await claimParked(racing, DIR, undefined, hold), { steps: [], unreadable: [], held: 0 });
    assert.equal(await files.read(claimPath), undefined);
  });

  it('takes a step its hold wrote no claim for, which then runs unclaimed', async () => {
    const files = new MemoryFiles();
    await park(files, DIR, STEP);
    assert.deepEqual(await claimParked(files, DIR, undefined, async () => undefined), { steps: [STEP], unreadable: [], held: 0 });
  });

  it('names a file that is no parked step and leaves it, ignoring other files and a write not yet renamed', async () => {
    const torn = parkedPathOf(DIR, '20300108-100000-1');
    const files = new MemoryFiles({ [torn]: '{"v":1,', [join(DIR, 'notes.txt')]: 'x', [`${parkedPathOf(DIR, 'x')}.12.1.tmp`]: '{' });
    assert.equal(await hasParked(files, DIR), true);
    assert.deepEqual(await claimParked(files, DIR), { steps: [], unreadable: [torn], held: 0 });
    assert.equal(files.get(torn), '{"v":1,');
    assert.equal(await hasParked(files, DIR, new Set([torn])), false, 'a file already found no step keeps no dispatcher running');
  });

  it('leaves a step queued after a run that is still to end, and takes it once that run ended', async () => {
    const files = new MemoryFiles();
    await park(files, DIR, AFTER);
    const asked: string[] = [];
    const held = await claimParked(files, DIR, async (id) => {
      asked.push(id);
      return true;
    });
    assert.deepEqual(held, { steps: [], unreadable: [], held: 1 });
    assert.deepEqual(asked, [STEP.id]);
    assert.equal(await hasParked(files, DIR), true, 'a held step keeps its dispatcher running');
    assert.deepEqual(await claimParked(files, DIR, async () => false), { steps: [AFTER], unreadable: [], held: 0 });
  });

  it('leaves a step queued after a run this same claim took, whatever the folder order', async () => {
    const files = new MemoryFiles();
    await park(files, DIR, STEP);
    await park(files, DIR, AFTER);
    assert.deepEqual(await claimParked(files, DIR, async () => false), { steps: [STEP], unreadable: [], held: 1 });
    assert.deepEqual(await claimParked(files, DIR, async () => false), { steps: [AFTER], unreadable: [], held: 0 });
  });

  it('names the step parked after a run, and none for a run no step follows or a folder that does not exist (T7656)', async () => {
    const files = new MemoryFiles();
    assert.equal(await parkedAfter(files, DIR, STEP.id), undefined);
    await park(files, DIR, STEP);
    await park(files, DIR, AFTER);
    await files.write(join(DIR, 'torn.parked.json'), '{"v":2');
    assert.deepEqual([await parkedAfter(files, DIR, STEP.id), await parkedAfter(files, DIR, AFTER.id), await parkedAfter(files, DIR, LATER.id)], [AFTER, undefined, undefined]);
  });

  it('finds nothing in a folder that does not exist', async () => {
    const files = new MemoryFiles();
    assert.equal(await hasParked(files, DIR), false);
    assert.deepEqual(await claimParked(files, DIR), { steps: [], unreadable: [], held: 0 });
  });
});
