import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatConfig } from '../config/load.ts';
import type { JsonRecord } from '../core/guards.ts';
import { toJsonlLine } from '../core/jsonl.ts';
import type { RecallHit } from '../recall/recall-index.ts';
import { RENAMES_PATH, type CliHarness } from '../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { renameOf } from '../testing/rename.ts';
import { SUB_TEAMS, teamConfigOf, treeHarness } from '../testing/team-tree.ts';
import { UsageError } from './args.ts';
import { recallAccessOf, type RecallTeam } from './recall-access.ts';
import { RefusedError } from './runtime.ts';

/** A register whose working set holds `recent` and leaves `old` to the archive, counting each read of either. */
class FakeRegister {
  snapshotReads = 0;
  historyReads = 0;
  private readonly recent: readonly string[];
  private readonly old: readonly string[];

  constructor(recent: readonly string[] = [], old: readonly string[] = []) {
    this.recent = recent;
    this.old = old;
  }

  snapshot(): ReturnType<RecallTeam['register']['snapshot']> {
    this.snapshotReads += 1;
    return Promise.resolve({ state: { tasks: new Set(this.recent) }, retired: this.old.length === 0 ? null : { count: this.old.length } });
  }

  history(): ReturnType<RecallTeam['register']['history']> {
    this.historyReads += 1;
    return Promise.resolve({ state: { tasks: new Set([...this.recent, ...this.old]) }, retired: null });
  }
}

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
    return (await recallAccessOf(runtime, { team, register: new FakeRegister() }, flag)).session;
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
  const hitOf = (path: string, source: RecallHit['source'] = 'memory'): RecallHit => ({ path, source, outside: false, score: 1, lines: ['one', 'two'], context: { at: 0 } });

  /** The paths shown of `hits`, and the count left out, for a session of a team with `register`. */
  async function shownOf(hits: readonly RecallHit[], register: RecallTeam['register'] = new FakeRegister()): Promise<readonly [readonly string[], number]> {
    const kit = await treeHarness();
    await kit.files.write('/notes/kept.md', 'kept');
    await kit.files.write('/notes/empty.md', '');
    await kit.files.write('/notes/closed.md', 'closed');
    const files = new FaultyFiles(kit.files).fail('readHead', '/notes/closed.md', systemError('EACCES'));
    const access = await recallAccessOf(kit.runtime({ files }), { team: 'app', register }, 'alpha');
    const { hits: shown, leftOut } = await access.readable(hits);
    return [shown.map((hit) => hit.path), leftOut];
  }

  it('keeps the files that open, in order, and counts one that is gone and one that is refused', async () => {
    const hits = ['/notes/empty.md', '/notes/gone.md', '/notes/closed.md', '/notes/kept.md'].map((path) => hitOf(path));
    assert.deepEqual(await shownOf(hits), [['/notes/empty.md', '/notes/kept.md'], 2]);
  });

  it('shows a task the working set holds without reading the history', async () => {
    const register = new FakeRegister(['T1'], ['T2']);
    assert.deepEqual(await shownOf([hitOf('T1', 'task')], register), [['T1'], 0]);
    assert.equal(register.historyReads, 0);
  });

  it('reads the history once for the tasks the working set left to the archive', async () => {
    const register = new FakeRegister(['T1'], ['T2', 'T3']);
    const hits = ['T3', 'T9', 'T1', 'T2'].map((id) => hitOf(id, 'task'));
    assert.deepEqual(await shownOf(hits, register), [['T3', 'T1', 'T2'], 1]);
    assert.equal(register.historyReads, 1);
  });

  it('reads no history when the working set holds every task ever written', async () => {
    const register = new FakeRegister(['T1']);
    assert.deepEqual(await shownOf([hitOf('T9', 'task')], register), [[], 1]);
    assert.equal(register.historyReads, 0);
  });

  it('reads no register when no hit is a task', async () => {
    const register = new FakeRegister(['T1'], ['T2']);
    assert.deepEqual(await shownOf([hitOf('/notes/kept.md')], register), [['/notes/kept.md'], 0]);
    assert.deepEqual([register.snapshotReads, register.historyReads], [0, 0]);
  });

  it('keeps the tasks it found when the history does not read, and counts the rest', async () => {
    const recent = new FakeRegister(['T1'], ['T2']);
    const register = { snapshot: () => recent.snapshot(), history: () => Promise.reject(new Error('a segment is missing')) };
    assert.deepEqual(await shownOf([hitOf('T1', 'task'), hitOf('T2', 'task')], register), [['T1'], 1]);
  });
});
