import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CaseHeader, CaseRecord } from '../cases/record.ts';
import { formatConfig } from '../config/load.ts';
import type { JsonRecord } from '../core/guards.ts';
import { toJsonlLine } from '../core/jsonl.ts';
import type { RecallHit, SourceState } from '../recall/recall-index.ts';
import type { Task } from '../register/fold.ts';
import { LOCAL_REF_PREFIX } from '../register/model.ts';
import { caseHeader } from '../testing/case-records.ts';
import { RENAMES_PATH, type CliHarness } from '../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { renameOf } from '../testing/rename.ts';
import { testTask } from '../testing/task.ts';
import { SUB_TEAMS, teamConfigOf, treeHarness } from '../testing/team-tree.ts';
import { UsageError } from './args.ts';
import { recallAccessOf, type RecallTeam } from './recall-access.ts';
import { RefusedError } from './runtime.ts';

/** What every file and every task's note below holds, and when it was written: the harness's own time. */
const TEXT = 'The relay binds the loopback address.';
const WRITTEN_AT = '2030-01-08T10:00:00.000Z';
/** The state an index built from them holds. */
const INDEXED: SourceState = { size: 37, changedAt: Date.UTC(2030, 0, 8, 10) };

const onTracker = (id: string): Task => testTask({ id, owner: 'bravo', ref: 'gh:acme/web#7', note: TEXT, updatedAt: WRITTEN_AT });
const keptOff = (id: string, owner = 'bravo'): Task => ({ ...onTracker(id), owner, ref: `${LOCAL_REF_PREFIX}not public yet` });
const byId = (tasks: readonly Task[]): ReadonlyMap<string, Task> => new Map(tasks.map((task) => [task.id, task]));

/** A register whose working set holds `recent` and leaves `old` to the archive, counting each read of either. */
class FakeRegister {
  snapshotReads = 0;
  historyReads = 0;
  private readonly recent: readonly Task[];
  private readonly old: readonly Task[];

  constructor(recent: readonly Task[] = [], old: readonly Task[] = []) {
    this.recent = recent;
    this.old = old;
  }

  snapshot(): ReturnType<RecallTeam['register']['snapshot']> {
    this.snapshotReads += 1;
    return Promise.resolve({ state: { tasks: byId(this.recent) }, retired: this.old.length === 0 ? null : { count: this.old.length } });
  }

  history(): ReturnType<RecallTeam['register']['history']> {
    this.historyReads += 1;
    return Promise.resolve({ state: { tasks: byId([...this.recent, ...this.old]) }, retired: null });
  }
}

/** A team's records held by id; a read of any other id finds none. */
function recordsOf(...records: readonly CaseRecord[]): RecallTeam['cases'] {
  return { read: (id) => Promise.resolve(records.find(({ header }) => header.id === id)) };
}

const hitOf = (path: string, source: RecallHit['source'] = 'memory', indexed = INDEXED): RecallHit => ({ path, source, outside: false, score: 1, lines: ['one', 'two'], context: { at: 0 }, indexed });

interface Asked {
  /** The team asked for; app when left out. */
  readonly team?: string;
  readonly flag?: string;
  readonly variable?: string;
  /** What the team variable says. */
  readonly teamVariable?: string;
}

/** The session let in, or the refusal's class and text. */
async function answerOf(kit: CliHarness, { team = 'app', flag, variable, teamVariable }: Asked): Promise<string> {
  const env = { ...(variable === undefined ? {} : { TEAMRIG_SESSION: variable }), ...(teamVariable === undefined ? {} : { TEAMRIG_TEAM: teamVariable }) };
  const runtime = kit.runtime({ env });
  try {
    return (await recallAccessOf(runtime, { team, register: new FakeRegister(), cases: recordsOf() }, flag)).session;
  } catch (error) {
    if (error instanceof UsageError) return `usage: ${error.message}`;
    if (error instanceof RefusedError) return `refused: ${error.message}`;
    throw error;
  }
}

/** The tree with `roles` over each named team's own. */
async function treeWith(roles: Readonly<Record<string, JsonRecord>>): Promise<CliHarness> {
  const kit = await treeHarness({ roles: { lead: 'lead', ...roles['app'] } });
  for (const [team, config] of Object.entries(SUB_TEAMS)) {
    await kit.files.write(teamConfigOf(team), formatConfig({ ...config, roles: { lead: 'lead', ...roles[team] } }));
  }
  return kit;
}

const REVIEWS = /^refused: \S+ reviews security \(roles\.securityReviewer\), and a session that does gets nothing from recall/;
const UNNAMED = /^usage: --session \(or \$TEAMRIG_SESSION\) is required$/;
const UNKNOWN = /^refused: .*nobody/;

describe('recallAccessOf: who may ask', () => {
  const cases: readonly { readonly name: string; readonly roles?: Readonly<Record<string, JsonRecord>>; readonly asked: Asked; readonly gets: string | RegExp }[] = [
    { name: 'a session named by the flag', asked: { flag: 'alpha' }, gets: 'alpha' },
    { name: 'a session named by the variable', asked: { variable: ' alpha ' }, gets: 'alpha' },
    { name: 'the flag over the variable', asked: { flag: 'bravo', variable: 'alpha' }, gets: 'bravo' },
    { name: 'no session named', asked: {}, gets: UNNAMED },
    { name: 'a blank variable', asked: { variable: '  ' }, gets: UNNAMED },
    { name: 'a name with a space in it', asked: { flag: 'no name' }, gets: /^usage: --session "no name"/ },
    { name: 'a session not on the team', asked: { flag: 'nobody' }, gets: UNKNOWN },
    { name: 'a known flag beside a variable that names no session of the team', asked: { flag: 'bravo', variable: 'nobody' }, gets: UNKNOWN },
    { name: 'the security reviewer', roles: { app: { securityReviewer: 'alpha' } }, asked: { variable: 'alpha' }, gets: REVIEWS },
    { name: 'another session of a team with a reviewer', roles: { app: { securityReviewer: 'alpha' } }, asked: { flag: 'bravo' }, gets: 'bravo' },
    { name: 'the reviewer naming another session', roles: { app: { securityReviewer: 'alpha' } }, asked: { flag: 'bravo', variable: 'alpha' }, gets: REVIEWS },
    { name: 'another session naming the reviewer', roles: { app: { securityReviewer: 'alpha' } }, asked: { flag: 'alpha', variable: 'bravo' }, gets: REVIEWS },
    { name: 'a session that reviews a team right below', roles: { web: { securityReviewer: 'app/alpha' } }, asked: { flag: 'alpha' }, gets: REVIEWS },
    { name: 'a session that reviews a team two levels below', roles: { ui: { securityReviewer: 'app/alpha' } }, asked: { flag: 'alpha' }, gets: REVIEWS },
    { name: 'a session beside one that reviews a team below', roles: { web: { securityReviewer: 'app/alpha' } }, asked: { flag: 'bravo' }, gets: 'bravo' },
    { name: 'a session of a team reviewed from above', roles: { web: { securityReviewer: 'app/alpha' } }, asked: { team: 'web', flag: 'front' }, gets: 'front' },
    { name: 'a session with the id of the reviewer above', roles: { web: { securityReviewer: 'app/lead' } }, asked: { team: 'web', flag: 'lead' }, gets: 'lead' },
    { name: 'a session with the id a team below gives its own reviewer', roles: { web: { securityReviewer: 'lead' } }, asked: { flag: 'lead' }, gets: 'lead' },
    { name: 'a reviewer asking another team, where its id is a session that reviews nothing', roles: { app: { securityReviewer: 'lead' } }, asked: { team: 'web', variable: 'lead', teamVariable: 'app' }, gets: /^refused: recall answers for the caller's own team only: \$TEAMRIG_TEAM names app, not web$/ },
    { name: 'a session whose team variable names the team asked', asked: { team: 'web', variable: 'front', teamVariable: ' web ' }, gets: 'front' },
    { name: 'a session with a blank team variable', asked: { team: 'web', variable: 'front', teamVariable: ' ' }, gets: 'front' },
    { name: 'a session with no team variable', asked: { team: 'web', variable: 'front' }, gets: 'front' },
    { name: 'a team with no config', asked: { team: 'gone', flag: 'alpha' }, gets: /^refused: team gone has no config that reads/ },
  ];
  for (const { name, roles = {}, asked, gets } of cases) {
    it(`${typeof gets === 'string' ? 'lets in' : 'turns away'} ${name}`, async () => {
      const answer = await answerOf(await treeWith(roles), asked);
      if (typeof gets === 'string') {
        assert.equal(answer, gets);
      } else {
        assert.match(answer, gets);
      }
    });
  }

  it('knows a renamed reviewer by its new name and by its former one', async () => {
    const kit = await treeHarness({ names: { alpha: 'warden' }, roles: { lead: 'lead', securityReviewer: 'alpha' } });
    await kit.files.write(RENAMES_PATH, toJsonlLine({ ...renameOf('alpha', 'sentry', 'warden') }));
    for (const name of ['alpha', 'warden', 'sentry']) {
      assert.match(await answerOf(kit, { flag: name }), REVIEWS, name);
    }
  });
});

describe('recallAccessOf: a config that does not say who reviews', () => {
  const CLOSED = /^refused: the config of team (\S+) does not say clearly who reviews security/;
  const closedBy = async (kit: CliHarness, asked: Asked): Promise<string | undefined> => CLOSED.exec(await answerOf(kit, asked))?.[1];

  it('turns every session away while the role does not read, on the team or on one below it', async () => {
    assert.equal(await closedBy(await treeWith({ app: { securityReviewer: 7 } }), { flag: 'bravo' }), 'app');
    assert.equal(await closedBy(await treeWith({ ui: { securityReviewer: 7 } }), { flag: 'bravo' }), 'ui');
  });

  it('turns every session away while a config does not read at all, since its team may be one below', async () => {
    const kit = await treeHarness();
    await kit.files.write(teamConfigOf('torn'), '{ not json');
    assert.equal(await closedBy(kit, { flag: 'bravo' }), 'torn');
  });

  it('minds neither a role that does not read above or beside the team, nor a folder with no config', async () => {
    const kit = await treeWith({ app: { securityReviewer: 7 }, ops: { securityReviewer: 7 } });
    await kit.files.write(teamConfigOf('bare').replace('config.json', 'notes.md'), 'no config here');
    assert.equal(await answerOf(kit, { team: 'web', flag: 'front' }), 'front');
  });
});

describe('recallAccessOf: which hits are shown', () => {
  /** The paths shown of `hits`, and the count left out, for a session of a team with `register`. */
  async function shownOf(hits: readonly RecallHit[], register: RecallTeam['register'] = new FakeRegister(), most = hits.length): Promise<readonly [readonly string[], number]> {
    const kit = await treeHarness();
    await kit.files.write('/notes/kept.md', TEXT);
    await kit.files.write('/notes/empty.md', '');
    await kit.files.write('/notes/closed.md', TEXT);
    const files = new FaultyFiles(kit.files).fail('readHead', '/notes/closed.md', systemError('EACCES'));
    const access = await recallAccessOf(kit.runtime({ files }), { team: 'app', register, cases: recordsOf() }, 'alpha');
    const { hits: shown, leftOut } = await access.readable(hits, most);
    return [shown.map((hit) => hit.path), leftOut];
  }

  it('stops once it has the most asked for, counting only the hits it passed over on the way', async () => {
    const register = new FakeRegister([onTracker('T1')], [onTracker('T2')]);
    const hits = [hitOf('/notes/gone.md'), hitOf('T1', 'task'), hitOf('/notes/gone.md'), hitOf('/notes/kept.md'), hitOf('T2', 'task'), hitOf('/notes/gone.md')];
    assert.deepEqual(await shownOf(hits, register, 2), [['T1', '/notes/kept.md'], 2]);
    assert.deepEqual([register.snapshotReads, register.historyReads], [1, 0], 'a hit past the last one shown is not judged');
    assert.deepEqual(await shownOf(hits, register, 0), [[], 0]);
  });

  it('keeps the files that open, in order, and counts one that is gone and one that is refused', async () => {
    const hits = [hitOf('/notes/empty.md', 'memory', { ...INDEXED, size: 0 }), ...['/notes/gone.md', '/notes/closed.md', '/notes/kept.md'].map((path) => hitOf(path))];
    assert.deepEqual(await shownOf(hits), [['/notes/empty.md', '/notes/kept.md'], 2]);
  });

  it('keeps no file of another size or time of change than the indexed one', async () => {
    for (const source of ['memory', 'skill'] as const) {
      const hits = [{ ...INDEXED, size: INDEXED.size + 1 }, { ...INDEXED, changedAt: INDEXED.changedAt - 1 }, INDEXED].map((indexed) => hitOf('/notes/kept.md', source, indexed));
      assert.deepEqual(await shownOf(hits), [['/notes/kept.md'], 2], source);
    }
  });

  it('keeps no task with an event since the build, whatever it changed', async () => {
    const later = '2030-01-08T10:00:00.001Z';
    const changes: readonly (readonly [string, Partial<Task>])[] = [
      ['another note', { note: 'The relay binds every address.' }],
      ['a note as long as the old one', { note: 'The relay binds the localhost address', updatedAt: later }],
      ['no note', { note: null }],
      ['evidence beside the note', { evidence: 'pull 7 merged' }],
      ['only its status', { status: 'done', updatedAt: later }],
    ];
    for (const [name, change] of changes) {
      assert.deepEqual(await shownOf([hitOf('T1', 'task')], new FakeRegister([{ ...onTracker('T1'), ...change }])), [[], 1], name);
    }
    assert.deepEqual(await shownOf([hitOf('T1', 'task')], new FakeRegister([], [{ ...onTracker('T1'), updatedAt: later }])), [[], 1], 'from the archive');
  });

  it('shows a task the working set holds without reading the history', async () => {
    const register = new FakeRegister([onTracker('T1')], [onTracker('T2')]);
    assert.deepEqual(await shownOf([hitOf('T1', 'task')], register), [['T1'], 0]);
    assert.equal(register.historyReads, 0);
  });

  it('reads the history once for the tasks the working set left to the archive', async () => {
    const register = new FakeRegister([onTracker('T1')], [onTracker('T2'), onTracker('T3')]);
    const hits = ['T3', 'T9', 'T1', 'T2'].map((id) => hitOf(id, 'task'));
    assert.deepEqual(await shownOf(hits, register), [['T3', 'T1', 'T2'], 1]);
    assert.equal(register.historyReads, 1);
  });

  it('reads no history when the working set holds every task ever written', async () => {
    const register = new FakeRegister([onTracker('T1')]);
    assert.deepEqual(await shownOf([hitOf('T9', 'task')], register), [[], 1]);
    assert.equal(register.historyReads, 0);
  });

  it('reads no register when no hit is a task', async () => {
    const register = new FakeRegister([onTracker('T1')], [onTracker('T2')]);
    assert.deepEqual(await shownOf([hitOf('/notes/kept.md')], register), [['/notes/kept.md'], 0]);
    assert.deepEqual([register.snapshotReads, register.historyReads], [0, 0]);
  });

  it('keeps the tasks it found when the history does not read, and counts the rest', async () => {
    const recent = new FakeRegister([onTracker('T1')], [onTracker('T2')]);
    const register = { snapshot: () => recent.snapshot(), history: () => Promise.reject(new Error('a segment is missing')) };
    assert.deepEqual(await shownOf([hitOf('T1', 'task'), hitOf('T2', 'task')], register), [['T1'], 1]);
  });
});

/** The sessions of the harness's team, with charlie leading bravo, who owns the tasks kept off the tracker below. */
const LED: JsonRecord = { sessions: ['lead', 'alpha', 'bravo', 'charlie'], leads: { charlie: ['bravo'] } };
const EVERYONE = ['lead', 'charlie', 'bravo', 'alpha'];
/** Who sees what is about a task bravo keeps off the tracker. */
const ITS_OWN = ['lead', 'charlie', 'bravo'];

describe('recallAccessOf: a task kept off the tracker', () => {
  const RECORD = '/cases/C3-a-record.md';
  const NEWER = '/cases/C4-a-newer-record.md';
  const recordOf = (header: Partial<CaseHeader>, body = 'The relay binds the loopback address.\n'): CaseRecord => ({ header: caseHeader({ title: 'A record', tasks: [], ...header }), body });

  interface Judged {
    readonly hit: RecallHit;
    readonly register?: RecallTeam['register'];
    readonly cases?: RecallTeam['cases'];
  }

  /** The sessions of `asking` that are shown the hit; each other one gets only the count of 1. */
  async function seenBy({ hit, register = new FakeRegister(), cases = recordsOf() }: Judged, asking: readonly string[] = EVERYONE, kit?: CliHarness): Promise<readonly string[]> {
    const own = kit ?? (await treeHarness(LED));
    await own.files.write(RECORD, TEXT);
    const seen: string[] = [];
    for (const session of asking) {
      const { hits, leftOut } = await (await recallAccessOf(own.runtime(), { team: 'app', register, cases }, session)).readable([hit], 1);
      assert.equal(hits.length + leftOut, 1, session);
      if (hits.length === 1) seen.push(session);
    }
    return seen;
  }

  const task = hitOf('T1', 'task');
  const record = hitOf(RECORD, 'case');
  const mixed = new FakeRegister([keptOff('T1'), onTracker('T2')]);
  const rows: readonly (Judged & { readonly name: string; readonly seen: readonly string[] })[] = [
    { name: 'its own note', hit: task, register: mixed, seen: ITS_OWN },
    { name: "a public task's note", hit: hitOf('T2', 'task'), register: mixed, seen: EVERYONE },
    { name: 'a record of it', hit: record, register: mixed, cases: recordsOf(recordOf({ tasks: ['T1'] })), seen: ITS_OWN },
    { name: 'a record of a public task', hit: record, register: mixed, cases: recordsOf(recordOf({ tasks: ['T2'] })), seen: EVERYONE },
    { name: 'a record of no task', hit: record, register: mixed, cases: recordsOf(recordOf({})), seen: EVERYONE },
    { name: 'a record of it and of a public task', hit: record, register: mixed, cases: recordsOf(recordOf({ tasks: ['T2', 'T1'] })), seen: ITS_OWN },
    { name: "a record that names it in its text only", hit: record, register: mixed, cases: recordsOf(recordOf({ tasks: ['T2'] }, 'The relay, as in (T1).\n')), seen: ITS_OWN },
    { name: 'a record that names it in its title only', hit: record, register: mixed, cases: recordsOf(recordOf({ title: 'Relay fix of T1', tasks: ['T2'] })), seen: ITS_OWN },
    { name: 'a record replaced by one of it', hit: { ...record, supersededBy: NEWER }, register: mixed, cases: recordsOf(recordOf({ tasks: ['T2'] }), recordOf({ id: 'C4', tasks: ['T1'] })), seen: ITS_OWN },
    { name: 'a record replaced by one of a public task', hit: { ...record, supersededBy: NEWER }, register: mixed, cases: recordsOf(recordOf({}), recordOf({ id: 'C4', tasks: ['T2'] })), seen: EVERYONE },
    { name: 'a record of a task the register does not hold', hit: record, register: mixed, cases: recordsOf(recordOf({ tasks: ['T9'] })), seen: [] },
    { name: 'a record of a public task that is done', hit: record, register: new FakeRegister([{ ...onTracker('T1'), status: 'done' }]), cases: recordsOf(recordOf({ tasks: ['T1'] })), seen: EVERYONE },
    { name: 'a record written anew since the build', hit: { ...record, indexed: { ...INDEXED, changedAt: INDEXED.changedAt - 1 } }, register: mixed, cases: recordsOf(recordOf({ tasks: ['T2'] })), seen: [] },
    { name: 'a record that is gone', hit: record, register: mixed, seen: [] },
    { name: 'a record whose folder does not read', hit: record, register: mixed, cases: { read: () => Promise.reject(systemError('EACCES')) }, seen: [] },
    { name: 'a record under a name no record has', hit: hitOf('/cases/notes.md', 'case'), register: mixed, cases: recordsOf(recordOf({})), seen: [] },
    { name: 'its own note, from the archive', hit: task, register: new FakeRegister([], [keptOff('T1')]), seen: ITS_OWN },
    { name: 'a record of it, from the archive', hit: record, register: new FakeRegister([], [keptOff('T1')]), cases: recordsOf(recordOf({ tasks: ['T1'] })), seen: ITS_OWN },
    { name: 'a record of a public task, from the archive', hit: record, register: new FakeRegister([], [onTracker('T1')]), cases: recordsOf(recordOf({ tasks: ['T1'] })), seen: EVERYONE },
    { name: 'its own note, its owner no longer on the team', hit: task, register: new FakeRegister([keptOff('T1', 'gone')]), seen: ['lead'] },
    { name: "its own note, the lead's own task", hit: task, register: new FakeRegister([keptOff('T1', 'lead')]), seen: ['lead'] },
  ];
  for (const { name, seen, ...judged } of rows) {
    it(`shows ${name} to ${seen.length === 0 ? 'nobody' : seen.join(', ')}`, async () => {
      assert.deepEqual(await seenBy(judged), seen);
    });
  }

  it('goes by the mark as it is when asked, set or lifted since the build', async () => {
    let now = onTracker('T1');
    const register = { snapshot: () => new FakeRegister([now]).snapshot(), history: () => new FakeRegister([now]).history() };
    const cases = recordsOf(recordOf({ tasks: ['T1'] }));
    assert.deepEqual([await seenBy({ hit: task, register }), await seenBy({ hit: record, register, cases })], [EVERYONE, EVERYONE]);
    now = keptOff('T1');
    assert.deepEqual([await seenBy({ hit: task, register }), await seenBy({ hit: record, register, cases })], [ITS_OWN, ITS_OWN]);
    now = onTracker('T1');
    assert.deepEqual([await seenBy({ hit: task, register }), await seenBy({ hit: record, register, cases })], [EVERYONE, EVERYONE]);
  });

  it('knows its owner by a new name and by a former one', async () => {
    const kit = await treeHarness({ ...LED, names: { bravo: 'relay' } });
    await kit.files.write(RENAMES_PATH, toJsonlLine({ ...renameOf('bravo', 'socket', 'relay') }));
    assert.deepEqual(await seenBy({ hit: task, register: mixed }, ['bravo', 'relay', 'socket', 'alpha'], kit), ['bravo', 'relay', 'socket']);
  });

  it('gives nothing of it to a session that names its owner by the flag', async () => {
    const kit = await treeHarness(LED);
    const access = await recallAccessOf(kit.runtime({ env: { TEAMRIG_SESSION: 'alpha' } }), { team: 'app', register: mixed, cases: recordsOf() }, 'bravo');
    assert.deepEqual(await access.readable([task], 1), { hits: [], leftOut: 1 });
  });

  it('reads the history once for all the hits of a question', async () => {
    const kit = await treeHarness(LED);
    await kit.files.write(RECORD, TEXT);
    const register = new FakeRegister([], [keptOff('T1'), onTracker('T2'), onTracker('T3')]);
    const access = await recallAccessOf(kit.runtime(), { team: 'app', register, cases: recordsOf(recordOf({ tasks: ['T2', 'T3'] })) }, 'alpha');
    assert.deepEqual(await access.readable([task, record, hitOf('T3', 'task')], 3), { hits: [record, hitOf('T3', 'task')], leftOut: 1 });
    assert.deepEqual([register.snapshotReads, register.historyReads], [1, 1]);
  });
});
