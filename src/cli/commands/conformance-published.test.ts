import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import { CliHarness, type CliResult } from '../../testing/cli-harness.ts';
import { WatchedFiles } from '../../testing/watched-files.ts';
import { EXIT } from '../runtime.ts';
import { PUBLISHED_INDEX } from './events-publish.ts';
import { PUBLISHED_DOCUMENTS } from './read.ts';

const HOME = join('/', 'client-home');
const SCRIPT = join('/', 'scripts', 'team.json');
const STATE = join(HOME, 'teams', 'demo', 'state');
const LOCK = join(STATE, 'publisher.lock');
const AT = '2026-01-05T09:00:00Z';
const WRONG_REVISION = '0000000000000000';
const OTHER_PID = 7;

const TEAM_CONFIG: JsonRecord = { configVersion: 1, team: { id: 'demo' }, sessions: ['lead', 'dev'], roles: { lead: 'lead' } };
const STEPS = [
  ['add', '--session', 'lead', '--title', 'Parse the input', '--description', 'what and why', '--priority', 'p2', '--owner', 'dev'],
  ['inbox', 'add', '--session', 'lead', '--to', 'dev', '--text', 'hello'],
] as const;
const CLIENT = ['conformance', 'client', '--script', SCRIPT, '--home', HOME] as const;

async function harnessWith(team: JsonRecord = TEAM_CONFIG): Promise<CliHarness> {
  const harness = new CliHarness();
  await harness.files.write(SCRIPT, JSON.stringify({ team, at: AT, steps: STEPS }));
  return harness;
}

/** What a publisher at fault leaves of one file: other fields, a text as it stands, or undefined for no file at all. */
type Alter = (published: JsonRecord) => JsonRecord | string | undefined;

/** A store that changes one published file as it is written, as a publisher at fault would write it. */
class AlteringFiles extends WatchedFiles {
  private readonly name: string;
  private readonly alter: Alter;

  constructor(harness: CliHarness, name: string, alter: Alter) {
    super(harness.files);
    this.name = name;
    this.alter = alter;
  }

  override async write(path: string, text: string): Promise<void> {
    if (basename(path) !== this.name) {
      return super.write(path, text);
    }
    const parsed: unknown = JSON.parse(text);
    assert.ok(isRecord(parsed));
    const altered = this.alter(parsed);
    if (altered !== undefined) {
      await super.write(path, typeof altered === 'string' ? altered : JSON.stringify(altered));
    }
  }
}

function rowsIn(index: JsonRecord, list: 'documents' | 'inbox'): readonly JsonRecord[] {
  const rows = index[list];
  assert.ok(Array.isArray(rows));
  return rows.filter(isRecord);
}

function publishedIn(result: CliResult): unknown {
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  const line: unknown = JSON.parse(result.stdout.at(-1) ?? '');
  assert.ok(isRecord(line));
  return line['published'];
}

describe('teamrig conformance client --published', () => {
  it('passes over the real publisher and names the documents it compared', async () => {
    const harness = await harnessWith();
    assert.deepEqual(publishedIn(await harness.run([...CLIENT, '--published'])), [...PUBLISHED_DOCUMENTS]);
  });

  it('checks a home at a smaller --steps, and again once a later run moved it forward', async () => {
    const harness = await harnessWith();
    assert.deepEqual(publishedIn(await harness.run([...CLIENT, '--steps', '0', '--published'])), [...PUBLISHED_DOCUMENTS]);
    assert.equal(await harness.files.read(LOCK), undefined, 'the publisher let its lock go');
    assert.deepEqual(publishedIn(await harness.run([...CLIENT, '--published'])), [...PUBLISHED_DOCUMENTS]);
  });

  it('checks the folder the script\'s own config moves the state to', async () => {
    const harness = await harnessWith({ ...TEAM_CONFIG, paths: { state: 'moved' } });
    assert.deepEqual(publishedIn(await harness.run([...CLIENT, '--published'])), [...PUBLISHED_DOCUMENTS]);
    assert.ok((await harness.files.read(join(HOME, 'teams', 'demo', 'moved', 'documents', 'tasks.json'))) !== undefined);
  });

  it('publishes nothing without the switch, and its line names no published document', async () => {
    const harness = await harnessWith();
    assert.equal(publishedIn(await harness.run(CLIENT)), undefined);
    assert.deepEqual(await harness.files.list(join(STATE, 'documents')), []);
  });

  for (const [why, file, alter, problem] of [
    ['a document differs from what read answers', 'tasks.json', (published) => ({ ...published, tasks: [] }), /^FAILED published tasks: its file differs from what read answers in tasks$/mu],
    [
      'the index leaves a document out',
      PUBLISHED_INDEX,
      (index) => ({ ...index, documents: rowsIn(index, 'documents').filter((row) => row['document'] !== 'plan') }),
      /^FAILED published plan: the index names it 0 times, not once$/mu,
    ],
    [
      'the index names a document that is not published',
      PUBLISHED_INDEX,
      (index) => ({ ...index, documents: [...rowsIn(index, 'documents'), { document: 'usage', revision: WRONG_REVISION }] }),
      /^FAILED published usage: the index names it, and it is not published$/mu,
    ],
    [
      'the index has another revision of a document',
      PUBLISHED_INDEX,
      (index) => ({ ...index, documents: rowsIn(index, 'documents').map((row) => (row['document'] === 'config' ? { ...row, revision: WRONG_REVISION } : row)) }),
      /^FAILED published config: the index has revision "0{16}", and read answers "[0-9a-f]{16}"$/mu,
    ],
    [
      'the index has another revision of an inbox',
      PUBLISHED_INDEX,
      (index) => ({ ...index, inbox: rowsIn(index, 'inbox').map((row) => (row['session'] === 'dev' ? { ...row, revision: WRONG_REVISION } : row)) }),
      /^FAILED published inbox of dev: the index has revision "0{16}", and read answers "[0-9a-f]{16}"$/mu,
    ],
    ['a document was never written', 'tasks.json', () => undefined, /^FAILED published tasks: its file is missing or no JSON object$/mu],
    ['a document is cut short', 'tasks.json', () => '{', /^FAILED published tasks: its file is missing or no JSON object$/mu],
    ['the index was never written', PUBLISHED_INDEX, () => undefined, /^FAILED published index: it is missing or no JSON object$/mu],
    ['the index is a list', PUBLISHED_INDEX, () => '[]', /^FAILED published index: it is missing or no JSON object$/mu],
    [
      'the index holds a row that names nothing',
      PUBLISHED_INDEX,
      (index) => ({ ...index, documents: [...rowsIn(index, 'documents'), 'tasks'] }),
      /^FAILED published \(unnamed\): the index names it, and it is not published$/mu,
    ],
    ['the index names another interface', PUBLISHED_INDEX, (index) => ({ ...index, interface: '0.1' }), /^FAILED published index: it names interface "0\.1", not /mu],
  ] as const satisfies readonly (readonly [string, string, Alter, RegExp])[]) {
    it(`fails when ${why}`, async () => {
      const harness = await harnessWith();
      const result = await harness.run([...CLIENT, '--published'], { files: new AlteringFiles(harness, file, alter) });
      assert.equal(result.code, EXIT.failed);
      assert.deepEqual(result.stdout, [], 'a failed check prints no JSON line');
      const failed = result.stderr.filter((line) => line.startsWith('FAILED'));
      assert.equal(failed.length, 1, failed.join('\n'));
      assert.match(failed.join('\n'), problem);
    });
  }

  it('fails, never passes, when another publisher holds the home', async () => {
    const harness = await harnessWith();
    assert.equal((await harness.run(CLIENT)).code, EXIT.ok);
    harness.sessionProcesses.add({ pid: OTHER_PID, parentPid: 1, name: 'node.exe', commandLine: 'teamrig events --json --publish' });
    const held = JSON.stringify({ pid: OTHER_PID, at: Date.parse(AT) + 60_000, id: 'other' });
    await harness.files.write(LOCK, held);
    const result = await harness.run([...CLIENT, '--published']);
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.stdout, []);
    assert.match(result.stderr.join('\n'), /^FAILED published index: events --publish ended with exit 0 before it published/mu);
    assert.equal(await harness.files.read(LOCK), held, 'the other publisher keeps its lock');
  });
});
