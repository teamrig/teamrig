import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { posix } from 'node:path';
import { formatCaseFile, type CaseHeader } from '../cases/record.ts';
import { FileCaseStore, type CaseStore } from '../cases/store.ts';
import { slashed } from '../core/local-path.ts';
import type { Task } from '../register/fold.ts';
import { GITHUB_SOURCE } from '../register/model.ts';
import { CASE_AT, caseHeader } from '../testing/case-records.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { knownPlace, testPaths, unknownPlacesPaths } from '../testing/host.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { testTask } from '../testing/task.ts';
import { assertGrowsLinearly } from '../testing/time-bound.ts';
import type { SourceRead } from './documents.ts';
import type { RecallSourceName } from './recall-index.ts';
import { fileState, QUOTED_LINE, readSources, type SourceDeps } from './sources.ts';

const HOME = '/u';
const PROJECT = '/w/app';
const CASES = '/t/cases';
const SKILLS = '/t/skills';
const HOST = testPaths();
const MEMORY = slashed(knownPlace(HOST.memoryFolder(HOME, PROJECT)));
const CHANGED_AT = 7_000;

/** A path as recall gives it: with forward slashes on every OS, where the platform's own `join` has others on Windows. */
function join(...parts: readonly string[]): string {
  return slashed(posix.join(...parts));
}

function world(files: Readonly<Record<string, string>> = {}, tasks: readonly Task[] = [], over: Partial<SourceDeps> = {}): SourceDeps & { readonly files: MemoryFiles } {
  const memory = new MemoryFiles(files, new FakeClock(CHANGED_AT));
  return {
    cases: new FileCaseStore(memory, over.paths?.cases ?? CASES, new InlineMutex()),
    paths: { cases: CASES, skills: SKILLS },
    userHome: HOME,
    project: PROJECT,
    hosts: [HOST],
    history: () => Promise.resolve({ state: { tasks: new Map(tasks.map((task) => [task.id, task])) } }),
    ...over,
    files: memory,
  };
}

async function sourceOf(deps: SourceDeps, source: RecallSourceName): Promise<SourceRead> {
  const read = (await readSources(deps)).find((each) => each.source === source);
  assert.ok(read !== undefined);
  return read;
}

function caseFile(header: Partial<CaseHeader>, body = '## Situation\nThe sync stopped.\n'): string {
  return formatCaseFile({ header: caseHeader({ status: 'confirmed', supersedes: [], ...header }), body });
}

describe('the path of everything recall reads', () => {
  it('has forward slashes alone, for each source and for what is skipped, under folders written with backslashes', async () => {
    const [userHome, project, cases, skills] = ['C:\\u', 'C:\\w\\app', 'C:\\t\\cases', 'C:\\t\\skills'];
    const memory = join(knownPlace(HOST.memoryFolder(userHome, project)));
    const files = {
      'C:/t/cases/C1.md': caseFile({ id: 'C1' }),
      'C:/t/cases/C2.md': 'no header\n',
      [join(memory, 'closed.md')]: 'a',
      [join(memory, 'open.md')]: 'b',
      'C:/t/skills/app-deploy/SKILL.md': 'Steps.\n',
    };
    const deps = world(files, [], { userHome, project, paths: { cases, skills } });
    deps.files.denyRead(join(memory, 'closed.md'));
    const reads = await readSources(deps);
    assert.deepEqual(reads.flatMap(({ documents }) => documents.map(({ path }) => path)), ['C:/t/cases/C1.md', join(memory, 'open.md'), 'C:/t/skills/app-deploy/SKILL.md']);
    assert.deepEqual(reads.flatMap(({ skipped }) => skipped.map(({ path }) => path)), ['C:/t/cases/C2.md', join(memory, 'closed.md')]);
  });
});

describe('the case records recall reads', () => {
  it('are the confirmed ones alone, each with the file to open, its date, kind, model and links', async () => {
    const path = join(CASES, 'C1-a-lock.md');
    const text = caseFile({ id: 'C1', title: 'A lock', supersedes: ['C9'] });
    const { read, documents, skipped } = await sourceOf(world({ [path]: text, [join(CASES, 'C2.md')]: caseFile({ id: 'C2', status: 'draft' }), [join(CASES, 'C3.md')]: caseFile({ id: 'C3', status: 'dropped' }) }), 'case');
    assert.deepEqual([read, skipped], [1, []]);
    assert.deepEqual(documents, [{
      source: 'case', path, title: 'C1 A lock', body: '## Situation\nThe sync stopped.\n\nAreas: sync, locks\n', outside: false, at: CASE_AT,
      size: Buffer.byteLength(text), changedAt: CHANGED_AT, record: { id: 'C1', kind: 'bug', model: 'some-model', supersedes: ['C9'] },
    }]);
  });

  it('count a file the store cannot read as skipped, with why', async () => {
    const { read, documents, skipped } = await sourceOf(world({ [join(CASES, 'C1.md')]: 'no header\n', [join(CASES, 'C2.md')]: caseFile({ id: 'C2' }) }), 'case');
    assert.deepEqual([read, documents.length, skipped.map(({ path }) => path)], [2, 1, [join(CASES, 'C1.md')]]);
    assert.notEqual(skipped[0]?.why, '');
  });

  it('skip one whose file may not be read, with why, and read the others', async () => {
    const files = {
      [join(CASES, 'C1-closed.md')]: caseFile({ id: 'C1' }),
      [join(CASES, 'C2-open.md')]: caseFile({ id: 'C2', title: 'Open' }),
      [join(CASES, 'C3-draft.md')]: caseFile({ id: 'C3', status: 'draft' }),
      [join(CASES, 'C4-broken.md')]: 'no header\n',
    };
    const deps = world(files);
    deps.files.denyRead(join(CASES, 'C1-closed.md'));
    const { read, documents, skipped } = await sourceOf(deps, 'case');
    assert.deepEqual([read, documents.map(({ title }) => title)], [3, ['C2 Open']]);
    assert.deepEqual(skipped, [
      { path: join(CASES, 'C1-closed.md'), why: 'it could not be read (EACCES)' },
      { path: join(CASES, 'C4-broken.md'), why: 'it does not read as a case record' },
    ]);
  });

  it('skip one that is confirmed no more, gone or locked, once it is read', async () => {
    const deps = world();
    const listed = ['C1', 'C2', 'C3'].map((id) => caseHeader({ id, status: 'confirmed' }));
    const refuse = (): Promise<never> => Promise.reject(new Error('recall writes no record'));
    const cases: CaseStore = {
      list: () => Promise.resolve({ headers: listed, skipped: [] }),
      read: async (id) => {
        if (id === 'C3') {
          throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        }
        return id === 'C1' ? { header: caseHeader({ id, status: 'dropped' }), body: '' } : undefined;
      },
      add: refuse,
      update: refuse,
    };
    const { read, documents, skipped } = await sourceOf({ ...deps, cases }, 'case');
    assert.deepEqual([read, documents], [3, []]);
    assert.deepEqual(skipped.map(({ why }) => why), ['it changed while it was read', 'it changed while it was read', 'it could not be read (EBUSY)']);
  });

  it('are marked outside for a quoted line, or for a task a tracker import wrote', async () => {
    const files = {
      [join(CASES, 'C1.md')]: caseFile({ id: 'C1', tasks: ['T1'] }),
      [join(CASES, 'C2.md')]: caseFile({ id: 'C2', tasks: ['T1'] }, '## Situation\n- > their words\n'),
      [join(CASES, 'C3.md')]: caseFile({ id: 'C3', tasks: ['T2'] }),
    };
    const { documents } = await sourceOf(world(files, [testTask({ id: 'T1' }), testTask({ id: 'T2', source: GITHUB_SOURCE })]), 'case');
    assert.deepEqual(documents.map(({ outside }) => outside), [false, true, true]);
  });
});

describe('the memory files recall reads', () => {
  it('are those of each AI CLI that keeps a folder, once each, without the index', async () => {
    const path = join(MEMORY, 'relay.md');
    const text = '---\nname: relay\ndescription: Where the relay binds\n---\nLoopback only.\n';
    const files = { [path]: text, [knownPlace(HOST.memoryIndex(HOME, PROJECT))]: '- relay\n', [join(MEMORY, 'quoted.md')]: 'He said:\n> bind it\n' };
    const { read, documents, skipped } = await sourceOf(world(files, [], { hosts: [HOST, unknownPlacesPaths(), HOST] }), 'memory');
    assert.deepEqual([read, skipped], [2, []]);
    assert.deepEqual(documents.find((document) => document.path === path), { source: 'memory', path, title: 'relay: Where the relay binds', body: text, outside: false, at: CHANGED_AT, size: Buffer.byteLength(text), changedAt: CHANGED_AT });
    assert.equal(documents.find((document) => document.path !== path)?.outside, true);
  });

  it('hold the size and time a file had before its text was read, so a write in between shows as a change', async () => {
    const path = join(MEMORY, 'relay.md');
    class WrittenMeanwhile extends MemoryFiles {
      override async read(asked: string): Promise<string | undefined> {
        await this.write(asked, 'Newer.\n');
        return super.read(asked);
      }
    }
    const files = new WrittenMeanwhile({ [path]: 'Old.\n' }, new FakeClock(CHANGED_AT));
    const { documents } = await sourceOf({ ...world(), files }, 'memory');
    assert.deepEqual(documents.map(({ body, size }) => [body, size]), [['Newer.\n', 5]]);
    assert.deepEqual(await fileState(files, path), { size: 7, changedAt: CHANGED_AT });
    assert.equal(await fileState(files, join(MEMORY, 'gone.md')), undefined);
  });

  it('are none, and no error, for AI CLIs that keep no folder', async () => {
    assert.deepEqual(await sourceOf(world({}, [], { hosts: [unknownPlacesPaths()] }), 'memory'), { source: 'memory', read: 0, documents: [], skipped: [] });
  });

  it('skip one that cannot be read, and read the others', async () => {
    const deps = world({ [join(MEMORY, 'closed.md')]: 'a', [join(MEMORY, 'open.md')]: 'b' });
    deps.files.denyRead(join(MEMORY, 'closed.md'));
    const { read, documents, skipped } = await sourceOf(deps, 'memory');
    assert.deepEqual([read, documents.map(({ title }) => title)], [2, ['open']]);
    assert.deepEqual(skipped, [{ path: join(MEMORY, 'closed.md'), why: 'it could not be read (EACCES)' }]);
  });
});

describe('the skills recall reads', () => {
  it("are the team's and each project folder's, not a folder without a skill file", async () => {
    const team = join(SKILLS, 'app-deploy', 'SKILL.md');
    const own = join(HOST.projectSkills(PROJECT), 'app-notes', 'SKILL.md');
    const files = { [team]: '---\ndescription: Ship it.\n---\nSteps.\n', [join(SKILLS, 'app-draft', 'README.md')]: 'none', [own]: 'Keep notes.\n' };
    const { read, documents, skipped } = await sourceOf(world(files), 'skill');
    assert.deepEqual([read, skipped], [2, []]);
    assert.deepEqual(documents.map(({ path, title }) => [path, title]), [[team, 'app-deploy: Ship it.'], [own, 'app-notes']]);
  });

  it('take a skill whose folder is a link', async () => {
    const path = join(SKILLS, 'app-shared', 'SKILL.md');
    const deps = world({ [path]: 'Steps.\n', '/opt/app-shared/SKILL.md': 'Steps.\n' });
    deps.files.link(join(SKILLS, 'app-shared'), '/opt/app-shared');
    const { read, documents, skipped } = await sourceOf(deps, 'skill');
    assert.deepEqual([read, documents.map((document) => document.path), skipped], [1, [path], []]);
  });

  it('skip a skill file that is itself a link, with why, and read the others', async () => {
    const linked = join(SKILLS, 'app-linked', 'SKILL.md');
    const plain = join(SKILLS, 'app-plain', 'SKILL.md');
    const deps = world({ [linked]: 'Private.\n', '/u/private.md': 'Private.\n', [plain]: 'Steps.\n' });
    deps.files.link(linked, '/u/private.md');
    const { read, documents, skipped } = await sourceOf(deps, 'skill');
    assert.deepEqual([read, documents.map(({ path }) => path)], [2, [plain]]);
    assert.deepEqual(skipped, [{ path: linked, why: 'it is a link, or no plain file' }]);
  });
});

describe('the mark of a quoted line', () => {
  it('is found after a line or paragraph separator too', () => {
    for (const text of ['He said:\u2028> do it', 'He said:\u2029 > do it']) {
      assert.match(text, QUOTED_LINE);
    }
  });

  it('is looked for in linear time in a long run of them', () => {
    for (const run of ['\u2028', '\u2029', '\u2028\u2029 ']) {
      assertGrowsLinearly(JSON.stringify(run), (count) => run.repeat(count), (text) => assert.doesNotMatch(text, QUOTED_LINE), { base: 2_500 });
    }
  });
});

describe('the tasks recall reads', () => {
  it('give their note, evidence and bug review, never the title or the description', async () => {
    const review = { cause: 'An early return', prevent: 'A spec' };
    const task = testTask({ id: 'T4', status: 'done', title: 'Secret plan', description: 'Told in private', note: 'Lock freed', evidence: 'pull 7 merged', review, updatedAt: '2030-01-08T00:00:00.000Z' });
    const { read, documents } = await sourceOf(world({}, [task, testTask({ id: 'T5' })]), 'task');
    const body = 'Lock freed\npull 7 merged\nAn early return\nA spec';
    const at = Date.UTC(2030, 0, 8);
    assert.equal(read, 1);
    assert.deepEqual(documents, [{ source: 'task', path: 'T4', title: '', body, outside: false, at, size: body.length, changedAt: at }]);
  });

  it('take a time that does not read as the epoch, so an index can still hold them', async () => {
    const { documents } = await sourceOf(world({}, [testTask({ note: 'Fixed', updatedAt: 'soon' })]), 'task');
    assert.deepEqual(documents.map(({ at, changedAt }) => [at, changedAt]), [[0, 0]]);
  });

  it('are marked outside for a quoted line, or when a tracker import wrote them', async () => {
    const notes = ['It is a > b here', 'Asked:\n> do it', '  > do it', 'Evidence: > do it', '1. > do it'];
    const tasks = [...notes.map((note, index) => testTask({ id: `T${index + 1}`, note })), testTask({ id: 'T9', note: 'Fixed', source: GITHUB_SOURCE })];
    const { documents } = await sourceOf(world({}, tasks), 'task');
    assert.deepEqual(documents.map(({ outside }) => outside), [false, true, true, true, true, true]);
  });
});
