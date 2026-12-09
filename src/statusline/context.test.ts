import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FakeClock } from '../testing/fake-clock.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { WatchedFiles } from '../testing/watched-files.ts';
import {
  CONTEXT_MAX_AGE_MS,
  CONTEXT_PRUNE_AGE_MS,
  contextPathOf,
  formatContext,
  isContextFresh,
  parseContext,
  ReadStampingFiles,
  writeContext,
  type StatusLineContext,
} from './context.ts';

const KIT = join('/', 'kit');
const CONFIG = join(KIT, 'teams', 'app', 'teamrig.json');
const RUSH = join(KIT, 'teams', 'app', 'state', 'rush.json');
const MEETINGS = join(KIT, 'teams', 'app', 'state', 'meetings');
const CWD = join('/', 'work', 'app');
const AT = Date.parse('2030-01-08T10:00:00Z');

const CONTEXT: StatusLineContext = {
  cwd: CWD,
  writtenAt: AT,
  snapshotDir: join(KIT, 'usage', 'live'),
  show: { folder: true, branch: true, pace: true },
  pace: {
    budget: { targetPct: 99.5, paceEndHoursBeforeReset: 1, quietHours: { startUtc: '22:00', endUtc: '05:00', action: 'warn', paceWeight: 0.2 } },
    teamWeekPath: join(KIT, 'teams', 'app', 'state', 'team-week.json'),
  },
  meeting: { kind: 'other', colour: 'yellow', text: 'in meeting', title: 'daily' },
  rush: 'rush to 18:00 IST',
  stamps: { [CONFIG]: '10:1', [RUSH]: null },
  listings: { [MEETINGS]: 'a.json\nb.json' },
};

describe('status line context', () => {
  it('reads back as written, outside a team too', () => {
    assert.deepEqual(parseContext(formatContext(CONTEXT)), CONTEXT);
    const outside: StatusLineContext = { ...CONTEXT, pace: undefined, meeting: undefined, rush: undefined, stamps: {}, listings: {} };
    assert.deepEqual(parseContext(formatContext(outside)), outside);
  });

  it("keeps only the budget's pace fields, though the caller passes the whole budget", () => {
    const budget = { ...CONTEXT.pace?.budget, targetPct: 90, paceEndHoursBeforeReset: 2, weeklyLimitW: 5 };
    const text = formatContext({ ...CONTEXT, pace: { budget, teamWeekPath: 'w.json' } });
    assert.doesNotMatch(text, /weeklyLimitW/);
    assert.equal(parseContext(text)?.pace?.budget.targetPct, 90);
  });

  it('reads any other text as no context', () => {
    const written = JSON.parse(formatContext(CONTEXT));
    for (const broken of [
      'not json',
      '[]',
      JSON.stringify({ ...written, v: 2 }),
      JSON.stringify({ ...written, writtenAt: 'soon' }),
      JSON.stringify({ ...written, show: { folder: true } }),
      JSON.stringify({ ...written, pace: { budget: { targetPct: 1 }, teamWeekPath: 'w' } }),
      JSON.stringify({ ...written, pace: { ...written.pace, budget: { ...written.pace.budget, quietHours: { startUtc: '1', endUtc: '2', action: 'nap' } } } }),
      JSON.stringify({ ...written, meeting: { kind: 'other', colour: 'y', title: 't' } }),
      JSON.stringify({ ...written, rush: 3 }),
      JSON.stringify({ ...written, stamps: { a: 1 } }),
      JSON.stringify({ ...written, listings: { a: null } }),
    ]) {
      assert.equal(parseContext(broken), undefined, broken);
    }
  });
});

describe('isContextFresh', () => {
  async function world(): Promise<{ files: MemoryFiles; context: StatusLineContext }> {
    const files = new MemoryFiles({ [CONFIG]: '{"team":"app"}', [join(MEETINGS, 'a.json')]: '{}' });
    const stamping = new ReadStampingFiles(files);
    await stamping.read(CONFIG);
    await stamping.read(RUSH);
    await stamping.list(MEETINGS);
    return { files, context: { ...CONTEXT, ...stamping.recorded() } };
  }

  it('holds in the same folder, under a minute old, with every file read unchanged', async () => {
    const { files, context } = await world();
    assert.equal(await isContextFresh(files, context, CWD, AT + CONTEXT_MAX_AGE_MS - 1), true);
  });

  it('fails once a file read changed, a missing one appeared, or a folder listed gained an entry', async () => {
    const changed = await world();
    await changed.files.write(CONFIG, '{"team":"app2"}');
    assert.equal(await isContextFresh(changed.files, changed.context, CWD, AT), false);
    const appeared = await world();
    await appeared.files.write(RUSH, '{}');
    assert.equal(await isContextFresh(appeared.files, appeared.context, CWD, AT), false);
    const listed = await world();
    await listed.files.write(join(MEETINGS, 'b.json'), '{}');
    assert.equal(await isContextFresh(listed.files, listed.context, CWD, AT), false);
  });

  it('fails in another folder, at a minute old, or written ahead of the clock', async () => {
    const { files, context } = await world();
    assert.equal(await isContextFresh(files, context, join('/', 'work', 'other'), AT), false);
    assert.equal(await isContextFresh(files, context, CWD, AT + CONTEXT_MAX_AGE_MS), false);
    assert.equal(await isContextFresh(files, context, CWD, AT - 1), false);
  });

  it('fails when a file cannot be stamped', async () => {
    const { files, context } = await world();
    const failing = new FaultyFiles(files).fail('stamp', CONFIG, systemError('EIO'));
    assert.equal(await isContextFresh(failing, context, CWD, AT), false);
  });
});

describe('ReadStampingFiles', () => {
  it('stamps each path once, before its first read, and passes every call through', async () => {
    const files = new MemoryFiles({ [CONFIG]: 'one' });
    const stamping = new ReadStampingFiles(files);
    const before = await files.stamp(CONFIG);
    assert.equal(await stamping.read(CONFIG), 'one');
    await files.write(CONFIG, 'two, longer');
    assert.equal(await stamping.read(CONFIG), 'two, longer');
    assert.deepEqual(stamping.recorded().stamps, { [CONFIG]: before ?? null });
  });

  it('counts a stamp, size, time, kind or real path asked as a read, and records no write', async () => {
    const paths = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => join('/', name));
    const stamping = new ReadStampingFiles(new MemoryFiles());
    await stamping.stamp(paths[0] ?? '');
    await stamping.size(paths[1] ?? '');
    await stamping.modifiedAt(paths[2] ?? '');
    await stamping.isPlainFile(paths[3] ?? '');
    await stamping.realPath(paths[4] ?? '');
    await stamping.readHead(paths[5] ?? '', 10);
    await stamping.readTail(paths[6] ?? '', 10);
    await stamping.write(join('/', 'written'), 'x');
    await stamping.append(join('/', 'appended'), 'x');
    assert.deepEqual(Object.keys(stamping.recorded().stamps).sort(), paths);
  });

  it("keeps a folder's first listing", async () => {
    const files = new MemoryFiles({ [join(MEETINGS, 'b.json')]: '{}', [join(MEETINGS, 'a.json')]: '{}' });
    const stamping = new ReadStampingFiles(files);
    assert.deepEqual((await stamping.list(MEETINGS)).sort(), ['a.json', 'b.json']);
    await files.write(join(MEETINGS, 'c.json'), '{}');
    await stamping.list(MEETINGS);
    assert.deepEqual(stamping.recorded().listings, { [MEETINGS]: 'a.json\nb.json' });
  });
});

describe('writeContext', () => {
  const OLD = contextPathOf(KIT, 'old-session');
  const RECENT = contextPathOf(KIT, 'recent-session');
  const OWN = contextPathOf(KIT, 'own-session');

  async function world(): Promise<{ files: MemoryFiles; clock: FakeClock }> {
    const clock = new FakeClock(AT - CONTEXT_PRUNE_AGE_MS);
    const files = new MemoryFiles({}, clock);
    await files.write(OLD, '{}');
    clock.advance(1);
    await files.write(RECENT, '{}');
    clock.advance(CONTEXT_PRUNE_AGE_MS - 1);
    return { files, clock };
  }

  it("writes the session's context and, on its first write, removes those no refresh rewrote in an hour", async () => {
    const { files } = await world();
    await writeContext(files, KIT, 'own-session', CONTEXT);
    assert.deepEqual(parseContext(files.get(OWN) ?? ''), CONTEXT);
    assert.deepEqual([files.get(OLD), files.get(RECENT)], [undefined, '{}']);
  });

  it('lists the folder only on the first write of a session', async () => {
    const { files } = await world();
    await files.write(OWN, '{}');
    const watched = new WatchedFiles(files);
    await writeContext(watched, KIT, 'own-session', CONTEXT);
    assert.equal(files.get(OLD), '{}');
    assert.equal(watched.touched().includes(join(KIT, 'statusline').replaceAll('\\', '/')), false);
  });
});
