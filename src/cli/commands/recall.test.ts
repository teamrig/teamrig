import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatCaseFile } from '../../cases/record.ts';
import { SecretShapes } from '../../core/secret-shapes.ts';
import type { RecallDocument, SourceRead } from '../../recall/documents.ts';
import type { RebuildReport, RecallAnswer, RecallIndex } from '../../recall/recall-index.ts';
import { readable } from '../../slash/plan.ts';
import { caseHeader } from '../../testing/case-records.ts';
import { CliHarness, EVENTS_PATH, OVERSEEN_TEAM, TEAM, TEAM_HOME, type CliResult } from '../../testing/cli-harness.ts';
import { MemoryRecallIndex } from '../../testing/memory-recall-index.ts';
import { caseDocument, readsOf, recallDocument } from '../../testing/recall-documents.ts';
import { UsageError } from '../args.ts';
import { COMMAND_TABLE } from '../run.ts';
import { EXIT, RefusedError } from '../runtime.ts';
import { RECALL_FRAME, RECALL_HITS, recallWith } from './recall.ts';

const QUESTION = 'relay loopback address';
const FOLDER = join(TEAM_HOME, 'state', 'recall');

/** An index that gives `answer` whatever it is asked. */
function answering(answer: RecallAnswer): RecallIndex {
  return { rebuild: () => Promise.resolve({ state: 'busy' }), query: () => Promise.resolve(answer) };
}

const recordPath = (id: string): string => join(TEAM_HOME, 'cases', `${id}-a-record.md`);

/** A record's document at its place in the team's own folder, where the command reads the record itself. */
function teamRecord(id: string, body: string, supersedes: readonly string[] = []): RecallDocument {
  return { ...caseDocument(id, body, { supersedes }), path: recordPath(id) };
}

/**
 * A harness holding the file of each document, a record as a record file, and the index built from them, each document
 * with the size its file has and written now, as a task's note is.
 */
async function built(documents: readonly RecallDocument[], kit = new CliHarness()): Promise<{ kit: CliHarness; index: MemoryRecallIndex }> {
  const read: RecallDocument[] = [];
  for (const document of documents) {
    const { path, source, body, record } = document;
    const header = record === undefined ? undefined : caseHeader({ id: record.id, title: 'A record', tasks: [], supersedes: record.supersedes });
    const text = header === undefined ? body : formatCaseFile({ header, body });
    if (source !== 'task') await kit.files.write(path, text);
    read.push({ ...document, size: Buffer.byteLength(text), changedAt: kit.clock.now() });
  }
  const index = new MemoryRecallIndex({ sources: () => Promise.resolve(readsOf(...read)), secrets: new SecretShapes(), clock: kit.clock });
  assert.equal((await index.rebuild()).state, 'built');
  return { kit, index };
}

/** The document of the task {@link withTask} adds. */
const TASK = recallDocument({ source: 'task', path: 'T1', title: '' });

/** A harness whose register holds one task of alpha's, its note the text of {@link TASK}. */
async function withTask(...flags: readonly string[]): Promise<CliHarness> {
  const kit = new CliHarness();
  await done(kit, 'add', '--title', 'Bind the relay', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', ...flags);
  await done(kit, 'set', 'T1', '--status', 'in-progress', '--note', TASK.body);
  return kit;
}

/** Runs a command as alpha and holds it to have worked. */
async function done(kit: CliHarness, ...argv: readonly string[]): Promise<void> {
  const { code, stdout, stderr } = await kit.run([...argv, '--session', 'alpha']);
  assert.equal(code, EXIT.ok, [...stdout, ...stderr].join('\n'));
}

/** The one line about hits left out, whatever the reason. */
const leftOutLine = (count: string): string => `${count} left out; to bring the index up to date: teamrig recall --rebuild`;

/** The command on `index`, its line read by the CLI's own table; a refusal or a usage error comes as its text. */
async function ask(kit: CliHarness, index: RecallIndex, words: readonly string[] = [QUESTION], session = 'alpha'): Promise<CliResult> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const runtime = kit.runtime({}, { stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) });
  const args = readable(['recall', ...words, '--session', session], COMMAND_TABLE);
  assert.ok(args !== undefined, 'the CLI does not read the line');
  try {
    return { code: await recallWith(() => index)(args, runtime), stdout, stderr };
  } catch (error) {
    if (error instanceof RefusedError) return { code: EXIT.refused, stdout: [...stdout, error.message], stderr };
    if (error instanceof UsageError) return { code: EXIT.usage, stdout, stderr: [error.message] };
    throw error;
  }
}

describe('teamrig recall: a question', () => {
  it('shows a hit as a place to look: where it is, its source and date, and its lines quoted under the frame', async () => {
    const { kit, index } = await built([recallDocument()]);
    const { code, stdout } = await ask(kit, index);
    assert.equal(code, EXIT.ok);
    assert.deepEqual(stdout, [
      '1 hit, best first; the index was built 2030-01-08 10:00 UTC.',
      RECALL_FRAME,
      '1. score 1.00, memory, 2030-01-07: /m/relay.md',
      '   > relay',
      '   > The relay binds the loopback address.',
    ]);
  });

  it('gives the best hits first, and no more than the limit', async () => {
    const weak = Array.from({ length: RECALL_HITS + 2 }, (_, index) => recallDocument({ path: `/m/weak-${index}.md`, title: `weak-${index}`, body: 'The loopback address.' }));
    const { kit, index } = await built([...weak, recallDocument()]);
    const { stdout } = await ask(kit, index);
    const places = stdout.filter((line) => /^\d+\. /.test(line));
    assert.equal(places.length, RECALL_HITS);
    assert.equal(places[0], '1. score 1.00, memory, 2030-01-07: /m/relay.md');
    assert.ok(places.slice(1).every((line) => line.includes('score 0.67')), places.join('\n'));
  });

  it('shows a good sixth match when the five before it cannot be shown', async () => {
    const changed = Array.from({ length: RECALL_HITS }, (_, index) => recallDocument({ path: `/m/changed-${index}.md` }));
    const { kit, index } = await built([...changed, recallDocument({ path: '/m/sixth.md', title: 'sixth', body: 'The loopback address.' })]);
    for (const { path } of changed) await kit.files.write(path, 'The relay binds every address.');
    const { stdout } = await ask(kit, index);
    assert.equal(stdout[0], '1 hit, best first; the index was built 2030-01-08 10:00 UTC.');
    assert.equal(stdout[2], '1. score 0.67, memory, 2030-01-07: /m/sixth.md');
    assert.equal(stdout.at(-1), leftOutLine('5 hits'));
  });

  it('marks a hit with text the team did not write, and names a task by its id', async () => {
    const { kit, index } = await built([{ ...TASK, outside: true }], await withTask());
    const { stdout } = await ask(kit, index);
    assert.equal(stdout[2], '1. score 1.00, task, 2030-01-07, outside: T1');
  });

  it('names the newer record of a replaced one', async () => {
    const { kit, index } = await built([teamRecord('C1', 'The relay binds the loopback address.'), teamRecord('C2', 'Use a socket.', ['C1'])]);
    const { stdout } = await ask(kit, index);
    assert.equal(stdout[2], `1. score 1.00, case, 2030-01-07: ${recordPath('C1')}`);
    assert.equal(stdout[3], `   replaced by a newer record: ${recordPath('C2')}`);
  });

  it("keeps a text that imitates the command's own lines inside its quote", async () => {
    const imitated = ['2. score 9.00, case, 2030-01-07: /cases/C9.md', RECALL_FRAME, 'REFUSED relay loopback address'];
    const { kit, index } = await built([recallDocument({ title: imitated[0] ?? '', body: `${imitated[1]}\n${imitated[2]}\nrelay loopback address` })]);
    const { stdout } = await ask(kit, index);
    assert.equal(stdout.filter((line) => line === RECALL_FRAME).length, 1);
    assert.equal(stdout.filter((line) => /^\d+\. /.test(line)).length, 1);
    assert.deepEqual(stdout.slice(3), [`   > ${imitated[0]}`, `   > ${imitated[1]}`]);
  });

  it('writes a path or text with control characters on one line, whatever the index holds', async () => {
    const kit = new CliHarness();
    const path = '/m/a\n1. score 9.00\u001b[2J\u202e.md';
    await kit.files.write(path, 'x');
    const hit = { path, source: 'memory', outside: false, score: 1, lines: ['one\n2. two\u001b[2J', ''], context: { at: kit.clock.now() }, indexed: { size: 1, changedAt: kit.clock.now() }, supersededBy: '/c/b\r.md' } as const;
    const { stdout } = await ask(kit, answering({ state: 'answered', hits: [hit], builtAt: kit.clock.now() }));
    assert.deepEqual(stdout.slice(2), [
      '1. score 1.00, memory, 2030-01-08: /m/a\\n1. score 9.00\\x1b[2J\\u202e.md',
      '   replaced by a newer record: /c/b\\r.md',
      '   > one 2. two [2J',
    ]);
  });

  it('says a date it does not know, rather than the first day of 1970', async () => {
    const { kit, index } = await built([recallDocument({ at: 0 })]);
    const { stdout } = await ask(kit, index);
    assert.equal(stdout[2], '1. score 1.00, memory, no known date: /m/relay.md');
  });

  it('says in one sentence that nothing matches, and exits as fine', async () => {
    const { kit, index } = await built([recallDocument()]);
    const { code, stdout } = await ask(kit, index, ['violet submarine']);
    assert.equal(code, EXIT.ok);
    assert.deepEqual(stdout, ['Nothing the team wrote matches the question; the index was built 2030-01-08 10:00 UTC.']);
  });

  it('leaves out a hit whose source is gone, and says so', async () => {
    const { kit, index } = await built([recallDocument(), recallDocument({ path: '/m/gone.md' })]);
    await kit.files.remove('/m/gone.md');
    const { stdout } = await ask(kit, index);
    assert.ok(!stdout.some((line) => line.includes('/m/gone.md')));
    assert.equal(stdout.at(-1), leftOutLine('1 hit'));
    await kit.files.remove('/m/relay.md');
    assert.deepEqual((await ask(kit, index)).stdout, [
      'None of the hits can be shown; the index was built 2030-01-08 10:00 UTC.',
      leftOutLine('2 hits'),
    ]);
  });

  const KEPT_OFF = ['--ref', 'local: not public yet'];
  const reasons: readonly { readonly name: string; readonly document?: RecallDocument; readonly flags?: readonly string[]; readonly session?: string; change(kit: CliHarness): Promise<unknown> }[] = [
    { name: 'a file that is gone', document: recallDocument(), change: (kit) => kit.files.remove('/m/relay.md') },
    { name: 'a file of another length', document: recallDocument(), change: (kit) => kit.files.write('/m/relay.md', 'The relay binds every address.') },
    { name: 'a file written later with as many letters', document: recallDocument(), change: (kit) => { kit.clock.advance(1); return kit.files.write('/m/relay.md', 'The relay binds the localhost address'); } },
    { name: 'a record written anew', document: teamRecord('C1', TASK.body), change: (kit) => kit.files.write(recordPath('C1'), formatCaseFile({ header: caseHeader({ id: 'C1', title: 'A record', tasks: [], supersedes: [] }), body: 'Use a socket.' })) },
    { name: 'a task with another note', change: (kit) => done(kit, 'update', 'T1', '--note', 'The relay binds every address.') },
    { name: 'a task with another title only', change: (kit) => { kit.clock.advance(1); return done(kit, 'update', 'T1', '--title', 'Bind it'); } },
    { name: "another session's task kept off the tracker", flags: KEPT_OFF, session: 'bravo', change: () => Promise.resolve() },
  ];
  for (const { name, document = TASK, flags = [], session = 'alpha', change } of reasons) {
    it(`shows a hit, then only the same sentence and count once it is ${name}`, async () => {
      const { kit, index } = await built([document], await withTask(...flags));
      assert.match((await ask(kit, index)).stdout[0] ?? '', /^1 hit, best first; /);
      await change(kit);
      assert.deepEqual((await ask(kit, index, [QUESTION], session)).stdout, [
        'None of the hits can be shown; the index was built 2030-01-08 10:00 UTC.',
        leftOutLine('1 hit'),
      ]);
      const json: unknown = JSON.parse((await ask(kit, index, [QUESTION, '--json'], session)).stdout[0] ?? '');
      assert.deepEqual(json, { builtAt: '2030-01-08T10:00:00.000Z', leftOut: 1, hits: [] });
    });
  }
});

describe('teamrig recall --json', () => {
  it('gives where each hit is and what it is, with none of its text', async () => {
    const { kit, index } = await built([
      teamRecord('C1', 'The relay binds the loopback address.'),
      teamRecord('C2', 'Use a socket.', ['C1']),
      recallDocument({ outside: true, at: 0 }),
    ]);
    const { stdout } = await ask(kit, index, [QUESTION, '--json']);
    assert.equal(stdout.length, 1);
    const parsed: unknown = JSON.parse(stdout[0] ?? '');
    assert.deepEqual(parsed, {
      builtAt: '2030-01-08T10:00:00.000Z',
      leftOut: 0,
      hits: [
        { score: 1, source: 'case', path: recordPath('C1'), outside: false, date: '2030-01-07T09:00:00.000Z', model: 'some-model', supersededBy: recordPath('C2') },
        { score: 1, source: 'memory', path: '/m/relay.md', outside: true, date: null, model: null, supersededBy: null },
      ],
    });
  });

  it('says when the index was built also when nothing matches', async () => {
    const { kit, index } = await built([recallDocument()]);
    const parsed: unknown = JSON.parse((await ask(kit, index, ['violet submarine', '--json'])).stdout[0] ?? '');
    assert.deepEqual(parsed, { builtAt: '2030-01-08T10:00:00.000Z', leftOut: 0, hits: [] });
  });
});

describe('teamrig recall: an index that does not answer', () => {
  const cases: readonly { readonly answer: RecallAnswer; readonly says: string }[] = [
    { answer: { state: 'missing' }, says: 'the recall index is not built yet; build it: teamrig recall --rebuild' },
    { answer: { state: 'damaged', why: 'not a\ndatabase' }, says: 'the recall index is damaged (not a database); build it anew: teamrig recall --rebuild' },
    { answer: { state: 'other-format', format: 9 }, says: 'the recall index is of format 9, which this teamrig does not read; build it anew: teamrig recall --rebuild' },
  ];
  for (const { answer, says } of cases) {
    it(`says it is ${answer.state} and names the build`, async () => {
      const result = await ask(new CliHarness(), answering(answer));
      assert.deepEqual(result, { code: EXIT.refused, stdout: [says], stderr: [] });
    });
  }

  it('refuses through the CLI with no index there, building none and leaving the register as it was', async () => {
    const kit = new CliHarness();
    await kit.run(['add', '--title', 'Bind the relay', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--session', 'alpha']);
    const before = kit.files.get(EVENTS_PATH);
    assert.ok(before !== undefined && before !== '');
    const result = await kit.run(['recall', QUESTION, '--session', 'alpha']);
    assert.equal(result.code, EXIT.refused);
    assert.deepEqual(result.stdout, ['REFUSED the recall index is not built yet; build it: teamrig recall --rebuild']);
    assert.equal(kit.files.get(EVENTS_PATH), before);
    assert.deepEqual(kit.files.paths().filter((path) => path.startsWith(FOLDER)), []);
  });
});

describe('teamrig recall --rebuild', () => {
  /** An index whose build ends as `report`; it holds nothing to ask. */
  function building(report: RebuildReport): RecallIndex {
    return { rebuild: () => Promise.resolve(report), query: () => Promise.resolve({ state: 'missing' }) };
  }

  it('says what each source gave, every document left out with why, and the old files that stayed', async () => {
    const skipped = [{ path: '/m/a\nBUILT.md', why: 'it could not\nbe read (EACCES)' }, { path: '/m/b.md', why: 'it changed while it was read' }];
    const sources = [{ source: 'case', read: 2, indexed: 2, skipped: [] }, { source: 'memory', read: 5, indexed: 3, skipped }] as const;
    const { code, stdout } = await ask(new CliHarness(), building({ state: 'built', sources, left: 2 }), ['--rebuild']);
    assert.equal(code, EXIT.ok);
    assert.deepEqual(stdout, [
      'BUILT the recall index',
      'case: 2 read, 2 indexed, 0 skipped',
      'memory: 5 read, 3 indexed, 2 skipped',
      '  skipped /m/a\\nBUILT.md: it could not be read (EACCES)',
      '  skipped /m/b.md: it changed while it was read',
      '2 older index files could not be removed yet; the next build tries again',
    ]);
  });

  it('names a skipped case record by its id alone, as its file name holds words of its title', async () => {
    const skipped = [
      { path: recordPath('C5'), why: 'it holds a value that looks like a secret' },
      { path: '/cases/notes on the relay.md', why: 'its name is not C<n>-<slug>.md' },
    ];
    const sources = [{ source: 'case', read: 2, indexed: 0, skipped }] as const;
    for (const report of [{ state: 'built', sources, left: 0 }, { state: 'kept', why: 'the disk is full', sources }] as const) {
      const { stdout } = await ask(new CliHarness(), building(report), ['--rebuild']);
      assert.deepEqual(stdout.slice(1), [
        'case: 2 read, 0 indexed, 2 skipped',
        '  skipped C5: it holds a value that looks like a secret',
        '  skipped a case file without a record id: its name is not C<n>-<slug>.md',
      ], report.state);
    }
  });

  it('fails when the counts do not add up, and the index built before still answers', async () => {
    const kit = new CliHarness();
    const relay = recallDocument({ changedAt: kit.clock.now() });
    await kit.files.write(relay.path, relay.body);
    let reads: readonly SourceRead[] = readsOf(relay);
    const index = new MemoryRecallIndex({ sources: () => Promise.resolve(reads), secrets: new SecretShapes(), clock: kit.clock });
    assert.equal((await ask(kit, index, ['--rebuild'])).code, EXIT.ok);
    reads = [{ source: 'memory', read: 3, documents: [recallDocument({ body: 'violet submarine' })], skipped: [] }];
    const { code, stdout } = await ask(kit, index, ['--rebuild']);
    assert.equal(code, EXIT.failed);
    assert.deepEqual(stdout, [
      'NOT BUILT: the counts do not add up: memory read 3, indexed 1, skipped 0; an index built before, if any, is still in use, as it was',
      'memory: 3 read, 1 indexed, 0 skipped',
    ]);
    assert.match((await ask(kit, index)).stdout[0] ?? '', /^1 hit, /);
  });

  it('fails while another build runs, and says so', async () => {
    assert.deepEqual(await ask(new CliHarness(), building({ state: 'busy' }), ['--rebuild']), {
      code: EXIT.failed,
      stdout: ['NOT BUILT: another build of the recall index is running; try again once it ends'],
      stderr: [],
    });
  });

  it('takes no question and no --json, and builds nothing then', async () => {
    let builds = 0;
    const index: RecallIndex = { ...building({ state: 'busy' }), rebuild: () => { builds += 1; return Promise.resolve({ state: 'busy' }); } };
    const both = await ask(new CliHarness(), index, [QUESTION, '--rebuild']);
    assert.deepEqual([both.code, both.stderr], [EXIT.usage, ['recall takes a question or --rebuild, not both: build first, then ask']]);
    const json = await ask(new CliHarness(), index, ['--rebuild', '--json']);
    assert.deepEqual([json.code, json.stderr], [EXIT.usage, ['recall --rebuild takes no --json']]);
    assert.equal(builds, 0);
  });

  it('gives a session that reviews security no listing, and builds nothing for it', async () => {
    let builds = 0;
    const index: RecallIndex = { ...building({ state: 'busy' }), rebuild: () => { builds += 1; return Promise.resolve({ state: 'busy' }); } };
    const { code, stdout } = await ask(new CliHarness(OVERSEEN_TEAM), index, ['--rebuild']);
    assert.equal(code, EXIT.refused);
    assert.match(stdout.join('\n'), /^alpha reviews security/);
    assert.equal(builds, 0);
  });
});

describe('teamrig recall: who asks, and what', () => {
  it('gives a session that reviews security nothing, before it opens the index', async () => {
    let opened = 0;
    const index: RecallIndex = { ...answering({ state: 'missing' }), query: () => { opened += 1; return Promise.resolve({ state: 'missing' }); } };
    const { code, stdout } = await ask(new CliHarness(OVERSEEN_TEAM), index);
    assert.equal(code, EXIT.refused);
    assert.match(stdout.join('\n'), /^alpha reviews security/);
    assert.equal(opened, 0);
  });

  it('needs one question that is not empty', async () => {
    const { kit, index } = await built([recallDocument()], new CliHarness(TEAM));
    assert.deepEqual((await ask(kit, index, [])).stderr, ['recall needs <question>']);
    assert.deepEqual((await ask(kit, index, ['  '])).stderr, ['recall needs <question>, in plain words']);
    assert.deepEqual((await ask(kit, index, ['relay', 'address'])).stderr, ['unexpected "address"']);
  });
});
